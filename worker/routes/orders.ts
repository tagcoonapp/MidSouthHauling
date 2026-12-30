import { Hono } from "hono";
import { isOrderForm, orderProblems, ORDER_FILES, ORDER_FORM_LABELS, rtoFields, rtoStyle, type OrderAnswers, type OrderForm } from "../../shared/orders";
import { lotName } from "../../shared/inventory";
import { RETAIL_NAMES, salesSize, serialStyleSize } from "../../shared/retailPrices";
import { salesPrices } from "../../shared/sales";
import { inventoryAccess } from "../../shared/domain";
import { newId, requirePermission } from "../auth";
import { pushNewOrder } from "../push";
import type { AppEnv } from "../env";
import { effectivePrice, loadDiscounts, priceSerial, type ItemRow } from "../inventory";

// ---------- Encryption: answers and pictures are sealed with AES-GCM; the key is the ORDER_KEY secret. ----------

const b64 = (u: Uint8Array) => { let s = ""; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));
let keyCache: { raw: string; key: CryptoKey } | null = null;
async function orderKey(env: AppEnv["Bindings"]): Promise<CryptoKey> {
  if (!env.ORDER_KEY) throw new Error("Order forms aren't set up (no encryption key).");
  if (keyCache?.raw === env.ORDER_KEY) return keyCache.key;
  const key = await crypto.subtle.importKey("raw", unb64(env.ORDER_KEY) as BufferSource, "AES-GCM", false, ["encrypt", "decrypt"]);
  keyCache = { raw: env.ORDER_KEY, key };
  return key;
}
async function seal(env: AppEnv["Bindings"], data: Uint8Array): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await orderKey(env), data as BufferSource));
  const out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
  return out;
}
async function open(env: AppEnv["Bindings"], data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: data.subarray(0, 12) as BufferSource }, await orderKey(env), data.subarray(12) as BufferSource));
}
const sealJson = async (env: AppEnv["Bindings"], v: unknown) => b64(await seal(env, new TextEncoder().encode(JSON.stringify(v))));
const openJson = async <T>(env: AppEnv["Bindings"], s: string) => JSON.parse(new TextDecoder().decode(await open(env, unb64(s)))) as T;

/** The building an order link points at, with today's prices. */
async function buildingFor(env: AppEnv["Bindings"], token: string) {
  const row = await env.DB.prepare("SELECT * FROM inventory WHERE order_token = ?").bind(token).first<ItemRow & { order_token: string }>();
  if (!row) return null;
  const ep = effectivePrice(row, await loadDiscounts(env.DB));
  const ps = priceSerial(row);
  const sp = salesPrices(ps, ep.cents, ep.condition);
  const cover = await env.DB.prepare("SELECT id FROM inventory_photos WHERE item_id = ? ORDER BY sort, created_at LIMIT 1").bind(row.id).first<{ id: string }>();
  return {
    row,
    info: {
      title: row.title || salesSize(ps) || "Portable building",
      building: salesSize(ps), serial: row.serial, condition: ep.condition, lot: row.lot ? lotName(row.lot) : "",
      available: row.status === "available",
      cashCents: ep.cents, downCents: sp.downCents, monthlyCents: sp.monthlyCents, sheetCents: ep.sheet,
      photo: cover ? `/api/public/orders/${token}/photo` : null,
    },
  };
}

// ---------- Public: the order form itself (no sign-in) ----------

export const publicOrderRoutes = new Hono<AppEnv>();

publicOrderRoutes.get("/:token", async (c) => {
  const b = await buildingFor(c.env, c.req.param("token"));
  if (!b) return c.json({ error: "This order link isn't valid. Ask the dealer for a new one." }, 404);
  return c.json(b.info);
});

publicOrderRoutes.get("/:token/photo", async (c) => {
  const row = await c.env.DB.prepare(
    "SELECT p.r2_key, p.content_type FROM inventory i JOIN inventory_photos p ON p.item_id = i.id WHERE i.order_token = ? ORDER BY p.sort, p.created_at LIMIT 1",
  ).bind(c.req.param("token")).first<{ r2_key: string; content_type: string }>();
  const obj = row ? await c.env.FILES.get(row.r2_key) : null;
  if (!obj) return c.notFound();
  return new Response(obj.body, { headers: { "content-type": row!.content_type, "cache-control": "public, max-age=3600" } });
});

const MAX_FILE = 12 * 1024 * 1024;

publicOrderRoutes.post("/:token", async (c) => {
  const ip = c.req.header("cf-connecting-ip") ?? "local";
  if (c.env.LOGIN_LIMITER) {
    const { success } = await c.env.LOGIN_LIMITER.limit({ key: `order:${ip}` });
    if (!success) return c.json({ error: "Too many tries. Wait a minute and send it again." }, 429);
  }
  const b = await buildingFor(c.env, c.req.param("token"));
  if (!b) return c.json({ error: "This order link isn't valid. Ask the dealer for a new one." }, 404);
  const form = await c.req.formData().catch(() => null);
  if (!form) return c.json({ error: "Couldn't read the form. Try again." }, 400);
  const which = form.get("form");
  if (!isOrderForm(which)) return c.json({ error: "Pick a form." }, 400);
  let a: OrderAnswers;
  try { a = JSON.parse(String(form.get("answers") ?? "")); } catch { return c.json({ error: "Couldn't read the form. Try again." }, 400); }
  const files: { kind: string; file: File }[] = [];
  for (const f of ORDER_FILES[which]) {
    const v = form.get(f.kind);
    if (v instanceof File && v.size > 0) files.push({ kind: f.kind, file: v });
  }
  const sig = form.get("signature");
  const signed = sig instanceof File && sig.size > 0;
  const problems = orderProblems(which, a, new Set(files.map((f) => f.kind)), signed);
  if (problems.length) return c.json({ error: `Please fill in ${problems.join(", ")}.`, problems }, 400);
  for (const f of files) {
    if (f.file.size > MAX_FILE) return c.json({ error: "A picture is too large (12 MB max)." }, 400);
    if (!/^(image\/|application\/pdf)/.test(f.file.type)) return c.json({ error: "Pictures must be photos (or a PDF)." }, 400);
  }
  if (signed) files.push({ kind: "signature", file: sig as File });
  // Keep only what this form asks for.
  const clean: OrderAnswers = which === "cash"
    ? { name: a.name, email: a.email, phone: a.phone, address: a.address, payPlan: a.payPlan, blocks: a.blocks, agreed: a.agreed }
    : { ...a, payPlan: undefined, ...(which === "rto" ? { cardCode: undefined } : {}) };
  const id = newId();
  const i = b.info;
  const nm = `${a.name.first.trim()} ${a.name.last.trim()}`;
  const addr = [a.address.street, a.address.street2, a.address.city, `${a.address.state} ${a.address.zip}`].map((x) => x?.trim()).filter(Boolean).join(", ");
  await c.env.DB.prepare(
    `INSERT INTO orders (id, item_id, form, name, email, phone, address, building, serial, lot, price_cents, down_cents, monthly_cents, pay_plan, data_enc, sheet_cents, condition)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, b.row.id, which, nm.slice(0, 120), a.email.trim().slice(0, 200), a.phone.trim().slice(0, 40), addr.slice(0, 400),
    i.building, i.serial, i.lot, i.cashCents, i.downCents, i.monthlyCents, which === "cash" ? a.payPlan ?? "" : "", await sealJson(c.env, clean), i.sheetCents, i.condition).run();
  for (const f of files) {
    const fid = newId();
    const key = `orders/${id}/${fid}`;
    await c.env.FILES.put(key, await seal(c.env, new Uint8Array(await f.file.arrayBuffer())), { httpMetadata: { contentType: "application/octet-stream" } });
    await c.env.DB.prepare("INSERT INTO order_files (id, order_id, kind, r2_key, content_type) VALUES (?, ?, ?, ?, ?)").bind(fid, id, f.kind, key, f.file.type || "image/png").run();
  }
  // Phone notification to Brett (home-screen app).
  c.executionCtx.waitUntil(pushNewOrder(c.env, {
    title: `New order: ${ORDER_FORM_LABELS[which]}`, body: `${nm}, ${i.building || i.title}${i.serial ? ` (${i.serial})` : ""}`, url: "/orders", tag: `order-${id}`,
  }).catch((e) => console.error("order push", e)));
  // Text the office phone.
  if (c.env.ALERT_EMAIL && c.env.ALERT_TO) {
    c.executionCtx.waitUntil(c.env.ALERT_EMAIL.send({
      from: { email: "quotes@midsouthsheds.com", name: "Mid South" }, to: c.env.ALERT_TO, subject: "New order",
      text: `New order (${ORDER_FORM_LABELS[which]}): ${nm}, ${i.building || i.title}${i.serial ? ` ${i.serial}` : ""}. midsouthsheds.com/orders`,
    }).catch((e) => console.error("order alert", e)));
  }
  return c.json({ ok: true });
});

// ---------- Office: orders (scheduler and owners only) ----------

/** Order links: anyone who can edit inventory (Brett, and his test account on his phone). Orders themselves stay office-only. */
export const orderLinkRoutes = new Hono<AppEnv>();
orderLinkRoutes.use("*", async (c, next) => {
  if (inventoryAccess(c.get("user")) !== "edit") return c.json({ error: "Only Brett can send order forms." }, 403);
  await next();
});
/** One building's three order links (made the first time they're asked for). */
orderLinkRoutes.get("/:itemId", async (c) => {
  const id = c.req.param("itemId");
  let row = await c.env.DB.prepare("SELECT order_token FROM inventory WHERE id = ?").bind(id).first<{ order_token: string | null }>();
  if (!row) return c.json({ error: "Building not found." }, 404);
  if (!row.order_token) {
    const token = b64(crypto.getRandomValues(new Uint8Array(12))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    await c.env.DB.prepare("UPDATE inventory SET order_token = ? WHERE id = ? AND order_token IS NULL").bind(token, id).run();
    row = await c.env.DB.prepare("SELECT order_token FROM inventory WHERE id = ?").bind(id).first<{ order_token: string | null }>();
  }
  const u = new URL(c.req.url);
  const base = /^(localhost|127\.)/.test(u.hostname) ? u.origin : `https://${u.host}`;
  const t = row!.order_token!;
  return c.json({ cash: `${base}/order/${t}?f=cash`, rto_card: `${base}/order/${t}?f=rto_card`, rto: `${base}/order/${t}?f=rto` });
});


export const orderRoutes = new Hono<AppEnv>();
orderRoutes.use("*", requirePermission("viewFinancial"));

interface OrderRow {
  id: string; item_id: string | null; form: OrderForm; status: string; name: string; email: string; phone: string; address: string;
  building: string; serial: string; lot: string; price_cents: number | null; down_cents: number | null; monthly_cents: number | null;
  pay_plan: string; data_enc: string; created_at: string; sheet_cents?: number | null; condition?: string; processed_at: string | null; card_deleted_at: string | null; rto_entered_at: string | null;
}
const summary = (r: OrderRow) => ({
  id: r.id, itemId: r.item_id, form: r.form, status: r.status, name: r.name, email: r.email, phone: r.phone, address: r.address,
  building: r.building, serial: r.serial, lot: r.lot, priceCents: r.price_cents, downCents: r.down_cents, monthlyCents: r.monthly_cents,
  payPlan: r.pay_plan, createdAt: r.created_at, processedAt: r.processed_at, cardDeletedAt: r.card_deleted_at, rtoEnteredAt: r.rto_entered_at,
});

orderRoutes.get("/", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM orders ORDER BY status = 'new' DESC, created_at DESC LIMIT 300").all<OrderRow>();
  return c.json(results.map(summary));
});

orderRoutes.get("/count", async (c) => {
  const r = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE status = 'new'").first<{ n: number }>();
  return c.json({ new: r?.n ?? 0 });
});

orderRoutes.get("/:id", async (c) => {
  const r = await c.env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(c.req.param("id")).first<OrderRow>();
  if (!r) return c.json({ error: "Order not found." }, 404);
  const { results: files } = await c.env.DB.prepare("SELECT id, kind, content_type FROM order_files WHERE order_id = ? ORDER BY created_at").bind(r.id).all<{ id: string; kind: string; content_type: string }>();
  const answers = await openJson<OrderAnswers>(c.env, r.data_enc);
  // RTO Streamline sheet: style and size from the serial (or the building's typed style/size), sheet price as of the order.
  let sheet = r.sheet_cents ?? null, condition = r.condition || "new", style = "", width: number | null = null, length: number | null = null;
  const item = r.item_id ? await c.env.DB.prepare("SELECT * FROM inventory WHERE id = ?").bind(r.item_id).first<ItemRow>() : null;
  const ss = serialStyleSize((item ? priceSerial(item) : "") || r.serial);
  if (ss) { style = rtoStyle(RETAIL_NAMES[ss.code] ?? ""); [width, length] = ss.size.split("x").map(Number) as [number, number]; }
  if (item && sheet === null) { const ep = effectivePrice(item, await loadDiscounts(c.env.DB)); sheet = ep.sheet; if (!r.condition) condition = ep.condition; }
  const rto = rtoFields({ condition, serial: r.serial, sheetCents: sheet, priceCents: r.price_cents, monthlyCents: r.monthly_cents }, answers, style, width, length);
  return c.json({ ...summary(r), sheetCents: sheet, condition, answers, rto, files: files.map((f) => ({ id: f.id, kind: f.kind, url: `/api/orders/files/${f.id}` })) });
});

orderRoutes.get("/files/:fid", async (c) => {
  const f = await c.env.DB.prepare("SELECT r2_key, content_type, kind, order_id FROM order_files WHERE id = ?").bind(c.req.param("fid")).first<{ r2_key: string; content_type: string; kind: string; order_id: string }>();
  const obj = f ? await c.env.FILES.get(f.r2_key) : null;
  if (!f || !obj) return c.notFound();
  const bytes = await open(c.env, new Uint8Array(await obj.arrayBuffer()));
  const ext = f.content_type.includes("pdf") ? "pdf" : f.content_type.split("/")[1] ?? "jpg";
  const name = c.req.query("download");
  return new Response(bytes as BodyInit, { headers: {
    "content-type": f.content_type, "cache-control": "private, no-store",
    ...(name ? { "content-disposition": `attachment; filename="${name.replace(/[^\w.-]/g, "_")}.${ext}"` } : {}),
  } });
});

orderRoutes.post("/:id/status", async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const s = b.status === "processed" || b.status === "canceled" || b.status === "new" ? b.status : null;
  const rto = typeof b.rtoEntered === "boolean" ? b.rtoEntered : null;
  if (!s && rto === null) return c.json({ error: "Nothing to change." }, 400);
  if (s) await c.env.DB.prepare("UPDATE orders SET status = ?, processed_at = CASE WHEN ? = 'processed' THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ELSE processed_at END WHERE id = ?").bind(s, s, c.req.param("id")).run();
  if (rto !== null) await c.env.DB.prepare(`UPDATE orders SET rto_entered_at = ${rto ? "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')" : "NULL"} WHERE id = ?`).bind(c.req.param("id")).run();
  return c.json({ ok: true });
});

/** After the card has been charged: remove the card picture and its security code for good. */
orderRoutes.post("/:id/delete-card", async (c) => {
  const r = await c.env.DB.prepare("SELECT * FROM orders WHERE id = ?").bind(c.req.param("id")).first<OrderRow>();
  if (!r) return c.json({ error: "Order not found." }, 404);
  const a = await openJson<OrderAnswers>(c.env, r.data_enc);
  delete a.cardCode;
  const { results: cards } = await c.env.DB.prepare("SELECT id, r2_key FROM order_files WHERE order_id = ? AND kind = 'card'").bind(r.id).all<{ id: string; r2_key: string }>();
  for (const f of cards) await c.env.FILES.delete(f.r2_key);
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM order_files WHERE order_id = ? AND kind = 'card'").bind(r.id),
    c.env.DB.prepare("UPDATE orders SET data_enc = ?, card_deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").bind(await sealJson(c.env, a), r.id),
  ]);
  return c.json({ ok: true });
});
