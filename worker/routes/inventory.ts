import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { inventoryAccess } from "../../shared/domain";
import { isInventoryLot, lotName, sameBuilding } from "../../shared/inventory";
import { retailPriceCents, salesSize } from "../../shared/retailPrices";
import { salesPrices } from "../../shared/sales";
import { newId } from "../auth";
import type { AppEnv } from "../env";
import { checkItemAgainstTasks, soaPostType, takeDownSoa, toItem, wpFetch, wpReady, type ItemRow } from "../inventory";

export const inventoryRoutes = new Hono<AppEnv>();
const canSee: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (!inventoryAccess(c.get("user"))) return c.json({ error: "You don't have access to this." }, 403);
  await next();
};
const canEdit: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (inventoryAccess(c.get("user")) !== "edit") return c.json({ error: "Only Brett can change inventory." }, 403);
  await next();
};
inventoryRoutes.use("*", canSee);

const SELECT = `SELECT i.*, j.customer_name AS delivered_customer FROM inventory i LEFT JOIN jobs j ON j.id = i.delivered_job_id`;
async function load(db: D1Database, where = "", binds: unknown[] = []) {
  const { results } = await db.prepare(`${SELECT} ${where} ORDER BY i.status = 'available' DESC, i.created_at DESC LIMIT 500`).bind(...binds).all<ItemRow>();
  if (!results.length) return [];
  const { results: photos } = await db.prepare(
    `SELECT id, item_id FROM inventory_photos WHERE item_id IN (${results.map(() => "?").join(",")}) ORDER BY sort, created_at`,
  ).bind(...results.map((r) => r.id)).all<{ id: string; item_id: string }>();
  return results.map((r) => toItem(r, photos.filter((p) => p.item_id === r.id)));
}
const one = async (db: D1Database, id: string) => (await load(db, "WHERE i.id = ?", [id]))[0] ?? null;

inventoryRoutes.get("/", async (c) => {
  return c.json({
    items: await load(c.env.DB, "WHERE i.status != 'archived' OR i.updated_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')"),
    wordpress: { ready: wpReady(c.env), postType: await soaPostType(c.env.DB) },
    soaLinks: await soaLinks(c.env.DB),
    access: inventoryAccess(c.get("user")),
  });
});

const str = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : undefined);
const price = (v: unknown): number | null | undefined => {
  if (v === null || v === "") return null;
  if (v === undefined) return undefined;
  const n = Number(String(v).replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : undefined;
};

inventoryRoutes.post("/", canEdit, async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const serial = (str(b.serial, 60) ?? "").toUpperCase();
  const lot = isInventoryLot(b.lot) ? b.lot : "";
  if (serial) {
    const { results } = await c.env.DB.prepare("SELECT id, serial FROM inventory WHERE status = 'available' AND serial != ''").all<{ id: string; serial: string }>();
    const dupe = results.find((r) => sameBuilding(r.serial, serial));
    if (dupe) return c.json({ error: "That serial is already in inventory.", id: dupe.id }, 409);
  }
  const id = newId();
  await c.env.DB.prepare("INSERT INTO inventory (id, serial, lot, details, price_cents, condition) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(id, serial, lot, str(b.details, 2000) ?? "", price(b.price) ?? (b.condition === "used" ? null : retailPriceCents(serial)), b.condition === "used" ? "used" : "new").run();
  return c.json(await one(c.env.DB, id), 201);
});

inventoryRoutes.patch("/:id", canEdit, async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const sets: string[] = [];
  const vals: unknown[] = [];
  const set = (col: string, v: unknown) => { sets.push(`${col} = ?`); vals.push(v); };
  const serial = str(b.serial, 60); if (serial !== undefined) set("serial", serial.toUpperCase());
  if (b.lot !== undefined) set("lot", isInventoryLot(b.lot) ? b.lot : "");
  for (const [k, col, max] of [["details", "details", 2000], ["title", "title", 200], ["description", "description", 8000], ["soaUrl", "soa_url", 500]] as const) {
    const v = str(b[k], max); if (v !== undefined) set(col, v);
  }
  const p = price(b.price); if (p !== undefined) set("price_cents", p);
  if (["none", "posted", "remove", "removed"].includes(b.soaStatus)) { set("soa_status", b.soaStatus); set("soa_error", ""); }
  if (b.condition === "new" || b.condition === "used") set("condition", b.condition);
  if (["none", "draft", "posted"].includes(b.fbStatus)) { set("fb_status", b.fbStatus); sets.push("fb_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')"); }
  if (["available", "sold", "delivered", "archived"].includes(b.status)) {
    set("status", b.status);
    if (b.status === "available") { sets.push("delivered_at = NULL", "delivered_job_id = NULL"); }
  }
  if (!sets.length) return c.json({ error: "Nothing to change." }, 400);
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')");
  await c.env.DB.prepare(`UPDATE inventory SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, c.req.param("id")).run();
  if (serial) await checkItemAgainstTasks(c.env, c.req.param("id")).catch((e) => console.error("inventory", e));
  const item = await one(c.env.DB, c.req.param("id"));
  return item ? c.json(item) : c.json({ error: "Not found." }, 404);
});

inventoryRoutes.delete("/:id", canEdit, async (c) => {
  const { results } = await c.env.DB.prepare("SELECT r2_key FROM inventory_photos WHERE item_id = ?").bind(c.req.param("id")).all<{ r2_key: string }>();
  await c.env.DB.prepare("DELETE FROM inventory WHERE id = ?").bind(c.req.param("id")).run();
  for (const p of results) await c.env.FILES.delete(p.r2_key).catch(() => {});
  return c.json({ ok: true });
});

// ---------- Photos ----------

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);

inventoryRoutes.post("/:id/photos", canEdit, async (c) => {
  const id = c.req.param("id");
  const item = await c.env.DB.prepare("SELECT id FROM inventory WHERE id = ?").bind(id).first();
  if (!item) return c.json({ error: "Not found." }, 404);
  const form = await c.req.formData();
  const files = form.getAll("photo").filter((f): f is File => typeof f !== "string");
  if (!files.length) return c.json({ error: "Pick a photo." }, 400);
  const max = await c.env.DB.prepare("SELECT COALESCE(MAX(sort), -1) AS m, COUNT(*) AS n FROM inventory_photos WHERE item_id = ?").bind(id).first<{ m: number; n: number }>();
  let sort = (max?.m ?? -1) + 1;
  for (const f of files) {
    if (!IMAGE_TYPES.has(f.type)) return c.json({ error: "Photos must be JPG, PNG, WebP or HEIC." }, 400);
    if (f.size > 15 * 1024 * 1024) return c.json({ error: "Each photo must be under 15 MB." }, 400);
    const pid = newId();
    const key = `inventory/${id}/${pid}`;
    await c.env.FILES.put(key, f.stream(), { httpMetadata: { contentType: f.type } });
    await c.env.DB.prepare("INSERT INTO inventory_photos (id, item_id, r2_key, content_type, sort) VALUES (?, ?, ?, ?, ?)").bind(pid, id, key, f.type, sort++).run();
  }
  return c.json(await one(c.env.DB, id));
});

inventoryRoutes.get("/photos/:pid", async (c) => {
  const p = await c.env.DB.prepare("SELECT r2_key, content_type FROM inventory_photos WHERE id = ?").bind(c.req.param("pid")).first<{ r2_key: string; content_type: string }>();
  if (!p) return c.json({ error: "Not found." }, 404);
  const obj = await c.env.FILES.get(p.r2_key);
  if (!obj) return c.json({ error: "Not found." }, 404);
  return new Response(obj.body, { headers: { "Content-Type": p.content_type, "Cache-Control": "private, max-age=86400" } });
});

/** Better pictures came in: delete the old ones (by id) after the new ones are uploaded. */
inventoryRoutes.post("/:id/photos/delete", canEdit, async (c) => {
  const id = c.req.param("id");
  const b = await c.req.json<{ ids?: unknown }>().catch(() => ({ ids: [] }));
  const ids = Array.isArray(b.ids) ? b.ids.filter((x): x is string => typeof x === "string").slice(0, 500) : [];
  for (const pid of ids) {
    const p = await c.env.DB.prepare("SELECT r2_key FROM inventory_photos WHERE id = ? AND item_id = ?").bind(pid, id).first<{ r2_key: string }>();
    if (!p) continue;
    await c.env.DB.prepare("DELETE FROM inventory_photos WHERE id = ?").bind(pid).run();
    await c.env.FILES.delete(p.r2_key).catch(() => {});
  }
  return c.json(await one(c.env.DB, id));
});

/** Make this the first (cover) photo. */
inventoryRoutes.post("/photos/:pid/cover", canEdit, async (c) => {
  const p = await c.env.DB.prepare("SELECT item_id FROM inventory_photos WHERE id = ?").bind(c.req.param("pid")).first<{ item_id: string }>();
  if (!p) return c.json({ error: "Not found." }, 404);
  const min = await c.env.DB.prepare("SELECT COALESCE(MIN(sort), 0) AS m FROM inventory_photos WHERE item_id = ?").bind(p.item_id).first<{ m: number }>();
  await c.env.DB.prepare("UPDATE inventory_photos SET sort = ? WHERE id = ?").bind((min?.m ?? 0) - 1, c.req.param("pid")).run();
  return c.json(await one(c.env.DB, p.item_id));
});

inventoryRoutes.delete("/photos/:pid", canEdit, async (c) => {
  const p = await c.env.DB.prepare("SELECT r2_key, item_id FROM inventory_photos WHERE id = ?").bind(c.req.param("pid")).first<{ r2_key: string; item_id: string }>();
  if (!p) return c.json({ error: "Not found." }, 404);
  await c.env.DB.prepare("DELETE FROM inventory_photos WHERE id = ?").bind(c.req.param("pid")).run();
  await c.env.FILES.delete(p.r2_key).catch(() => {});
  return c.json(await one(c.env.DB, p.item_id));
});

// ---------- Claude writes the listing ----------

const ListingSchema = z.object({
  title: z.string().describe("Short marketplace title, e.g. '12x24 Lofted Barn - Rent to Own, Free Delivery'"),
  description: z.string().describe("The full listing text"),
});
const LISTING_SYSTEM = `You write listings for portable buildings (Premier Portable Buildings) sold from Brett's lots in northeast Alabama,
posted on shedsofanniston.com and Facebook Marketplace. Write like a friendly local dealer: plain, upbeat, no hype words in all caps.
Use only what the details and photos show. Never invent features, dimensions, prices, warranties or financing terms that aren't given.
Include: new or used, the size and style, what's notable in the photos (doors, windows, loft, porch, color, roof), the lot it's on,
and the pricing exactly as given: the cash price, the rent-to-own down payment and the monthly payment (only the numbers given; don't
work out any others). The Facebook price box will show the down payment, so make it clear early in the description that the price shown
is the down payment and give the cash price too. End with a line inviting them to message or call (256) 399-3562.
Keep the description under 1,200 characters. No emojis in the title.`;

function toBase64(buf: ArrayBuffer): string {
  let s = "";
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

inventoryRoutes.post("/:id/write", canEdit, async (c) => {
  if (!c.env.ANTHROPIC_API_KEY) return c.json({ error: "Claude isn't set up on the site." }, 400);
  const row = await c.env.DB.prepare("SELECT * FROM inventory WHERE id = ?").bind(c.req.param("id")).first<ItemRow>();
  if (!row) return c.json({ error: "Not found." }, 404);
  const { results: photos } = await c.env.DB.prepare("SELECT r2_key, content_type FROM inventory_photos WHERE item_id = ? ORDER BY sort LIMIT 6").bind(row.id).all<{ r2_key: string; content_type: string }>();
  const content: Anthropic.ContentBlockParam[] = [];
  for (const p of photos) {
    if (!["image/jpeg", "image/png", "image/webp"].includes(p.content_type)) continue;
    const obj = await c.env.FILES.get(p.r2_key);
    if (!obj) continue;
    content.push({ type: "image", source: { type: "base64", media_type: p.content_type as "image/jpeg", data: toBase64(await obj.arrayBuffer()) } });
  }
  const sp = salesPrices(row.serial, row.price_cents, row.condition === "used" ? "used" : "new");
  const dollars = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
  const facts = [
    row.serial && `Serial: ${row.serial}`,
    salesSize(row.serial) && `Style and size (from the serial): ${salesSize(row.serial)}`,
    row.lot && `Lot: ${lotName(row.lot)}, AL`,
    `Condition: ${row.condition === "used" ? "used" : "new"}`,
    row.price_cents !== null && `Cash price: ${dollars(row.price_cents)}`,
    sp.downCents !== null && `Rent-to-own down payment: ${dollars(sp.downCents)}`,
    sp.monthlyCents !== null && `Rent-to-own monthly payment: ${dollars(sp.monthlyCents)}/month`,
    row.details && `Brett's notes: ${row.details}`,
  ].filter(Boolean).join("\n");
  content.push({ type: "text", text: `${facts || "No details given."}\n\nWrite the listing title and description.` });
  try {
    const client = new Anthropic({ apiKey: c.env.ANTHROPIC_API_KEY, maxRetries: 2, timeout: 90_000 });
    const res = await client.messages.parse({
      model: "claude-sonnet-5-5",
      max_tokens: 2000,
      system: LISTING_SYSTEM,
      output_config: { format: zodOutputFormat(ListingSchema) },
      messages: [{ role: "user", content }],
    });
    const out = res.parsed_output as z.infer<typeof ListingSchema> | null;
    if (!out) return c.json({ error: "Claude's answer was incomplete. Try again." }, 502);
    await c.env.DB.prepare("UPDATE inventory SET title = ?, description = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?")
      .bind(out.title.slice(0, 200), out.description.slice(0, 8000), row.id).run();
    return c.json(await one(c.env.DB, row.id));
  } catch (e) {
    return c.json({ error: `Claude couldn't write it: ${e instanceof Error ? e.message : String(e)}` }, 502);
  }
});

// ---------- Copy in from shedsofanniston.com (Claude in Chrome pastes a JSON list) ----------

inventoryRoutes.post("/import", canEdit, async (c) => {
  const b = await c.req.json().catch(() => ({}));
  let list: unknown;
  try { list = typeof b.text === "string" ? JSON.parse(b.text.trim().replace(/^```(?:json)?|```$/g, "")) : b.items; } catch { return c.json({ error: "That isn't a JSON list." }, 400); }
  if (!Array.isArray(list) || !list.length) return c.json({ error: "Paste the list first." }, 400);
  if (list.length > 300) return c.json({ error: "Up to 300 at a time." }, 400);
  const { results: have } = await c.env.DB.prepare("SELECT serial, soa_url FROM inventory WHERE status = 'available'").all<{ serial: string; soa_url: string }>();
  let added = 0, skipped = 0;
  const photoJobs: { id: string; urls: string[] }[] = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") { skipped++; continue; }
    const o = raw as Record<string, unknown>;
    const serial = (str(o.serial, 60) ?? "").toUpperCase();
    const url = str(o.url, 500) ?? "";
    if ((serial && have.some((h) => sameBuilding(h.serial, serial))) || (url && have.some((h) => h.soa_url && h.soa_url === url))) { skipped++; continue; }
    const id = newId();
    await c.env.DB.prepare("INSERT INTO inventory (id, serial, lot, title, description, price_cents, soa_status, soa_url, condition) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, serial, isInventoryLot(o.lot) ? o.lot : "", str(o.title, 200) ?? "", str(o.description, 8000) ?? "", price(o.price) ?? null, url ? "posted" : "none", url,
        String(o.condition ?? "").toLowerCase() === "used" ? "used" : "new").run();
    have.push({ serial, soa_url: url });
    added++;
    const urls = Array.isArray(o.photoUrls) ? o.photoUrls.filter((u): u is string => typeof u === "string" && /^https:\/\//.test(u)).slice(0, 20) : [];
    if (urls.length) photoJobs.push({ id, urls });
  }
  // Fetch the listing photos in the background.
  const env = c.env;
  const fetchPhotos = (async () => {
    for (const j of photoJobs) {
      let sort = 0;
      for (const u of j.urls) {
        try {
          const res = await fetch(u);
          const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim();
          if (!res.ok || !IMAGE_TYPES.has(type)) continue;
          const buf = await res.arrayBuffer();
          if (buf.byteLength > 15 * 1024 * 1024) continue;
          const pid = newId();
          const key = `inventory/${j.id}/${pid}`;
          await env.FILES.put(key, buf, { httpMetadata: { contentType: type } });
          await env.DB.prepare("INSERT INTO inventory_photos (id, item_id, r2_key, content_type, sort) VALUES (?, ?, ?, ?, ?)").bind(pid, j.id, key, type, sort++).run();
        } catch { /* skip that photo */ }
      }
    }
  })();
  try { c.executionCtx.waitUntil(fetchPhotos); } catch { await fetchPhotos; }
  return c.json({ added, skipped, photosComing: photoJobs.reduce((t, j) => t + j.urls.length, 0) });
});

// ---------- WordPress ----------

/** The listing types on shedsofanniston.com, so Brett can pick the one that holds the buildings. */
inventoryRoutes.get("/wordpress/types", canEdit, async (c) => {
  if (!wpReady(c.env)) return c.json({ error: "WordPress isn't connected yet." }, 400);
  const res = await wpFetch(c.env, "/wp/v2/types?context=edit");
  if (!res.ok) return c.json({ error: `WordPress said ${res.status}. Check the username and application password.` }, 400);
  const types = (await res.json()) as Record<string, { name: string; rest_base: string; slug: string }>;
  const skip = new Set(["attachment", "wp_block", "wp_template", "wp_template_part", "wp_navigation", "wp_font_family", "wp_font_face", "wp_global_styles", "nav_menu_item"]);
  const list = Object.values(types).filter((t) => !skip.has(t.slug)).map((t) => ({ name: t.name, restBase: t.rest_base }));
  // How many published items each has, to help pick.
  for (const t of list) {
    const r = await wpFetch(c.env, `/wp/v2/${t.restBase}?per_page=1&_fields=id`).catch(() => null);
    (t as { count?: number }).count = r?.ok ? Number(r.headers.get("x-wp-total") ?? 0) : undefined;
  }
  return c.json({ types: list });
});

inventoryRoutes.put("/wordpress", canEdit, async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const t = str(b.postType, 60);
  if (!t || !/^[a-z0-9_-]+$/i.test(t)) return c.json({ error: "Pick a listing type." }, 400);
  await c.env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('soaPostType', ?)").bind(t).run();
  return c.json({ postType: t });
});

/** Try taking a delivered building down from Sheds of Anniston now. */
inventoryRoutes.post("/:id/take-down", canEdit, async (c) => {
  const r = await takeDownSoa(c.env, c.req.param("id"));
  return c.json({ result: r, item: await one(c.env.DB, c.req.param("id")) });
});


// ---------- Sheds of Anniston links to send customers (e.g. the site filtered to one lot or style) ----------

export interface SoaLink { label: string; url: string }
async function soaLinks(db: D1Database): Promise<SoaLink[]> {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'soaLinks'").first<{ value: string }>();
  try { const v = JSON.parse(row?.value ?? "[]"); if (Array.isArray(v)) return v; } catch { /* fall through */ }
  return [];
}
inventoryRoutes.put("/soa-links", canEdit, async (c) => {
  const b = await c.req.json<{ links?: unknown }>().catch(() => ({ links: [] }));
  const links: SoaLink[] = (Array.isArray(b.links) ? b.links : [])
    .map((l) => ({ label: str((l as SoaLink)?.label, 80) ?? "", url: str((l as SoaLink)?.url, 1000) ?? "" }))
    .filter((l) => l.label || l.url)
    .slice(0, 100);
  for (const l of links) if (l.url && !/^https?:\/\//i.test(l.url)) return c.json({ error: `“${l.label || l.url}” needs a full link starting with https://` }, 400);
  await c.env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('soaLinks', ?)").bind(JSON.stringify(links)).run();
  return c.json({ links });
});

// Fill in the retail sheet cash price on new buildings that don't have a price yet.
inventoryRoutes.post("/fill-sheet-prices", canEdit, async (c) => {
  const { results } = await c.env.DB.prepare("SELECT id, serial FROM inventory WHERE status = 'available' AND condition = 'new' AND price_cents IS NULL").all<{ id: string; serial: string }>();
  let filled = 0;
  for (const r of results) {
    const cents = retailPriceCents(r.serial);
    if (cents === null) continue;
    await c.env.DB.prepare("UPDATE inventory SET price_cents = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").bind(cents, r.id).run();
    filled++;
  }
  return c.json({ filled, left: results.length - filled });
});

// ---------- Read the serial off a photo of the building's serial tag ----------

const SerialSchema = z.object({
  serial: z.string().describe("The serial number exactly as printed, e.g. ULB-305353-1224-092126. Empty if you can't read it."),
  confident: z.boolean().describe("true only if every character is clearly readable"),
});
const SERIAL_SYSTEM = `You read serial numbers off Premier Portable Buildings serial tags / stickers / stamped plates.
A serial looks like STYLE-NUMBER-SIZE-DATE with optional suffixes, for example ULB-305353-1224-092126, UC-288842E-1240-031826,
USUTX-277345-1016-092725-AWR. STYLE is letters (ULB, ULBC, UCLC, USLB, USLBC, UC, UCC, UPC, UG, UPG, UPLG, UUTX, USUTX, UPCS, UPGS, M…),
SIZE is width+length (816 = 8x16, 1224 = 12x24), DATE is MMDDYY. Copy it exactly as printed, letters uppercase, with dashes.
Don't guess characters you can't see: leave serial empty or set confident false.`;

inventoryRoutes.post("/:id/scan-serial", canEdit, async (c) => {
  if (!c.env.ANTHROPIC_API_KEY) return c.json({ error: "Claude isn't set up on the site." }, 400);
  const id = c.req.param("id");
  if (!(await c.env.DB.prepare("SELECT id FROM inventory WHERE id = ?").bind(id).first())) return c.json({ error: "Not found." }, 404);
  const form = await c.req.formData();
  const f = form.get("photo");
  if (!f || typeof f === "string") return c.json({ error: "Take a picture of the serial tag." }, 400);
  if (!["image/jpeg", "image/png", "image/webp"].includes(f.type)) return c.json({ error: "Use a JPG or PNG picture (on iPhone, Settings > Camera > Formats > Most Compatible)." }, 400);
  if (f.size > 15 * 1024 * 1024) return c.json({ error: "That picture is over 15 MB." }, 400);
  try {
    const client = new Anthropic({ apiKey: c.env.ANTHROPIC_API_KEY, maxRetries: 2, timeout: 60_000 });
    const res = await client.messages.parse({
      model: "claude-haiku-5-5",
      max_tokens: 500,
      system: SERIAL_SYSTEM,
      output_config: { format: zodOutputFormat(SerialSchema) },
      messages: [{ role: "user", content: [
        { type: "image", source: { type: "base64", media_type: f.type as "image/jpeg", data: toBase64(await f.arrayBuffer()) } },
        { type: "text", text: "Read the serial number." },
      ] }],
    });
    const out = res.parsed_output as z.infer<typeof SerialSchema> | null;
    const serial = (out?.serial ?? "").trim().toUpperCase().replace(/\s+/g, "");
    if (!serial || !/^[A-Z]+-\d+[A-Z]?-\d{3,4}/.test(serial)) return c.json({ error: "Couldn't read a serial in that picture. Try closer, straight on, without glare." }, 422);
    const { results: others } = await c.env.DB.prepare("SELECT id, serial FROM inventory WHERE id != ? AND serial != '' AND status IN ('available', 'sold')").bind(id).all<{ id: string; serial: string }>();
    if (others.some((o) => sameBuilding(o.serial, serial))) return c.json({ error: `${serial} is already on another building in inventory.`, serial }, 409);
    // Saved straight away; it's shown big so Brett can check it and fix a character if needed.
    await c.env.DB.prepare("UPDATE inventory SET serial = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").bind(serial, id).run();
    await checkItemAgainstTasks(c.env, id).catch((e) => console.error("inventory", e));
    return c.json({ serial, confident: !!out?.confident, item: await one(c.env.DB, id) });
  } catch (e) {
    return c.json({ error: `Claude couldn't read it: ${e instanceof Error ? e.message : String(e)}` }, 502);
  }
});
