import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { inventoryAccess } from "../../shared/domain";
import { isInventoryLot, lotName, sameBuilding, sizeFromTitle } from "../../shared/inventory";
import { buildListing } from "../../shared/listing";
import { RETAIL_NAMES, retailPriceCents, salesSize, serialStyleSize } from "../../shared/retailPrices";
import { cleanDiscounts, salesPrices } from "../../shared/sales";
import { newId } from "../auth";
import type { AppEnv } from "../env";
import { checkItemAgainstTasks, effectivePrice, priceSerial, loadDiscounts, soaPostType, takeDownSoa, toItem, wpFetch, wpReady, type ItemRow } from "../inventory";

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
  const { results: tags } = await db.prepare(
    `SELECT id, item_id FROM inventory_tags WHERE item_id IN (${results.map(() => "?").join(",")}) ORDER BY created_at DESC`,
  ).bind(...results.map((r) => r.id)).all<{ id: string; item_id: string }>();
  const discounts = await loadDiscounts(db);
  return results.map((r) => {
    const t = tags.find((x) => x.item_id === r.id);
    return { ...toItem(r, photos.filter((p) => p.item_id === r.id), discounts), tag: t ? { id: t.id, url: `/api/inventory/tags/${t.id}/photo` } : null };
  });
}
const one = async (db: D1Database, id: string) => (await load(db, "WHERE i.id = ?", [id]))[0] ?? null;

inventoryRoutes.get("/", async (c) => {
  return c.json({
    items: await load(c.env.DB, "WHERE i.status != 'archived' OR i.updated_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')"),
    wordpress: { ready: wpReady(c.env), postType: await soaPostType(c.env.DB) },
    soaLinks: await soaLinks(c.env.DB),
    discounts: await loadDiscounts(c.env.DB),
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
    .bind(id, serial, lot, str(b.details, 2000) ?? "", null, b.condition === "used" ? "used" : "new").run();
  return c.json(await one(c.env.DB, id), 201);
});

inventoryRoutes.patch("/:id", canEdit, async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const sets: string[] = [];
  const vals: unknown[] = [];
  const set = (col: string, v: unknown) => { sets.push(`${col} = ?`); vals.push(v); };
  const serial = str(b.serial, 60);
  if (serial) {
    const taken = await serialTaken(c.env.DB, serial.toUpperCase(), c.req.param("id"));
    if (taken) {
      const kept = await c.env.DB.prepare("SELECT status FROM inventory WHERE id = ?").bind(taken.id).first<{ status: string }>();
      if (kept?.status !== "available") return c.json({ error: `${serial.toUpperCase()} is already on a building marked sold.` }, 409);
      await mergeIntoExisting(c.env, c.executionCtx, c.req.param("id"), taken.id);
      autoWrite(c, taken.id);
      return c.json({ ...(await one(c.env.DB, taken.id)), merged: true });
    }
  }
  if (serial !== undefined) set("serial", serial.toUpperCase());
  if (b.photosUpdated === true) sets.push("photos_changed_at = NULL");
  if (b.priceUpdated === true) sets.push("price_changed_at = NULL");
  if (typeof b.manualStyle === "string") set("manual_style", RETAIL_NAMES[b.manualStyle] ? b.manualStyle : "");
  if (typeof b.manualSize === "string") set("manual_size", /^\d{1,2}x\d{1,2}$/.test(b.manualSize) ? b.manualSize : "");
  if (typeof b.manualYear === "string") set("manual_year", /^\d{2}$/.test(b.manualYear) ? b.manualYear : "");
  if (b.lot !== undefined) set("lot", isInventoryLot(b.lot) ? b.lot : "");
  for (const [k, col, max] of [["details", "details", 2000], ["title", "title", 200], ["description", "description", 8000], ["soaUrl", "soa_url", 500]] as const) {
    const v = str(b[k], max); if (v !== undefined) set(col, v);
  }
  if (b.title !== undefined || b.description !== undefined) set("listing_auto", 0);
  if (b.priceAuto === true) { set("price_manual", 0); set("price_cents", null); }
  else { const p = price(b.price); if (p !== undefined) { set("price_cents", p); set("price_manual", p === null ? 0 : 1); } }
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
  if (b.title === undefined && b.description === undefined && (serial !== undefined || b.condition !== undefined || b.price !== undefined || b.priceAuto || b.details !== undefined || b.manualStyle !== undefined || b.manualSize !== undefined || b.manualYear !== undefined)) autoWrite(c, c.req.param("id"));
  const item = await one(c.env.DB, c.req.param("id"));
  return item ? c.json(item) : c.json({ error: "Not found." }, 404);
});

inventoryRoutes.delete("/:id", canEdit, async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT r2_key FROM inventory_photos WHERE item_id = ? UNION ALL SELECT r2_key FROM inventory_tags WHERE item_id = ?",
  ).bind(c.req.param("id"), c.req.param("id")).all<{ r2_key: string }>();
  await c.env.DB.prepare("DELETE FROM inventory_tags WHERE item_id = ?").bind(c.req.param("id")).run();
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
  if (c.req.query("write") !== "0") autoWrite(c, id);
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
  color: z.string().describe("Main siding color in one or two words, e.g. 'Green', 'Taupe', 'Light Gray'"),
  style: z.string().describe("Building style for the title, e.g. 'Utility Storage Shed', 'Side Lofted Barn w/ 2 Windows', 'Lofted Barn Cabin', 'Center Cabin'"),
  hook: z.string().describe("One short upbeat sentence to open with, e.g. 'Brand new utility shed at 20% off this month!' or 'Tons of room for the money!'"),
  features: z.array(z.string()).describe("3-5 short bullets about the building, without the size: style, siding/trim/roof colors, doors, windows, loft, porch"),
  goodFor: z.string().describe("One sentence on what it's good for, e.g. 'Good for a tiny house, cabin, hunting camp, guest house, home office, or workshop.'"),
});
const LISTING_SYSTEM = `You fill in the photo-based parts of listings for portable buildings (Premier Portable Buildings) sold from Brett's
lots in northeast Alabama on shedsofanniston.com and Facebook Marketplace. The site adds the pricing, size, location and phone number
itself, so never write prices, sizes, payments or addresses. Write like a friendly local dealer: plain and upbeat.

Example of the parts for a new 10x16 utility shed:
color "Green"; style "Utility Storage Shed"; hook "Brand new utility shed at 20% off this month!";
features ["Classic utility style with tall walls", "Sage green siding with white trim and gray metal roof", "Double doors on the end"];
goodFor "Great for storing your mower, tools, and yard equipment."
Example for a used 12x32 center lofted barn cabin:
color "Taupe"; style "Center Lofted Barn Cabin"; hook "Clean building, ready for its next owner!";
features ["Center porch lofted barn cabin layout", "Lofts for extra overhead storage", "Taupe siding with white trim and metal roof", "Windows for natural light"];
goodFor "Good for a tiny house, cabin, hunting camp, guest house, home office, or workshop."

The style comes from the serial's style name given to you (Lofted Barn, Side Lofted Barn, Utility, Center Cabin...); you may add
"Storage Shed" to small utility/barn styles, or "w/ 2 Windows" style details you can see. Use only what the photos and notes show;
never invent features.

Look at every photo to describe the building itself as it came from Premier: style, color, trim, roof, doors, windows, loft, porch.
For USED buildings, ignore anything a previous owner added or changed: interior finish work (insulation, drywall, paneling, paint
inside, flooring), wiring, lights, outlets, AC units, plumbing, shelving, workbenches, furniture, stuff stored inside, and any damage
or wear. Don't mention any of it, even if it's in the photos. Only Brett's notes may add something beyond the building itself; if
his notes mention a feature, you may include it.`;

function toBase64(buf: ArrayBuffer): string {
  let s = "";
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Claude looks at the building's pictures and writes the title and description. Returns an error message, or "" when written. */
async function writeListing(env: AppEnv["Bindings"], id: string): Promise<string> {
  if (!env.ANTHROPIC_API_KEY) return "Claude isn't set up on the site.";
  const row = await env.DB.prepare("SELECT * FROM inventory WHERE id = ?").bind(id).first<ItemRow>();
  if (!row) return "Not found.";
  const { results: photos } = await env.DB.prepare("SELECT r2_key, content_type FROM inventory_photos WHERE item_id = ? ORDER BY sort, created_at LIMIT 6").bind(row.id).all<{ r2_key: string; content_type: string }>();
  const content: Anthropic.ContentBlockParam[] = [];
  for (const p of photos) {
    if (!["image/jpeg", "image/png", "image/webp"].includes(p.content_type)) continue;
    const obj = await env.FILES.get(p.r2_key);
    if (!obj) continue;
    content.push({ type: "image", source: { type: "base64", media_type: p.content_type as "image/jpeg", data: toBase64(await obj.arrayBuffer()) } });
  }
  const ep = effectivePrice(row, await loadDiscounts(env.DB));
  const ps = priceSerial(row);
  const sp = salesPrices(ps, ep.cents, ep.condition);
  const condition = row.condition === "used" ? "used" : "new";
  const facts = [
    salesSize(ps) && `Style and size: ${salesSize(ps)}`,
    `Condition: ${condition}`,
    ep.pct && !row.price_manual && `Discount: ${ep.pct}% off`,
    row.details && `Brett's notes: ${row.details}`,
  ].filter(Boolean).join("\n");
  content.push({ type: "text", text: `${facts || "No details given."}\n\nFill in the listing parts.` });
  try {
    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 2, timeout: 90_000 });
    const res = await client.messages.parse({
      model: "claude-sonnet-5-5",
      max_tokens: 2000,
      system: LISTING_SYSTEM,
      output_config: { format: zodOutputFormat(ListingSchema) },
      messages: [{ role: "user", content }],
    });
    const parts = res.parsed_output as z.infer<typeof ListingSchema> | null;
    if (!parts) return "Claude's answer was incomplete. Try again.";
    const out = buildListing(parts, {
      serial: ps, condition, lot: row.lot, cashCents: ep.cents, sheetCents: ep.sheet,
      pct: row.price_manual ? null : ep.pct, downCents: sp.downCents, monthlyCents: sp.monthlyCents,
    });
    await env.DB.prepare("UPDATE inventory SET title = ?, description = ?, listing_auto = 1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?")
      .bind(out.title.slice(0, 200), out.description.slice(0, 8000), row.id).run();
    return "";
  } catch (e) {
    return `Claude couldn't write it: ${e instanceof Error ? e.message : String(e)}`;
  }
}

/** Catch-up: write listings for buildings on the lot that have pictures but no listing yet (e.g. uploaded before auto-writing).
 * Each row is claimed first so overlapping runs never write the same building twice. */
export async function writeMissingListings(env: AppEnv["Bindings"], max = 12, parallel = 4): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT i.id FROM inventory i WHERE i.status = 'available' AND i.title = ''
       AND EXISTS (SELECT 1 FROM inventory_photos p WHERE p.item_id = i.id) ORDER BY i.created_at LIMIT ?`,
  ).bind(max).all<{ id: string }>();
  let done = 0;
  const queue = [...results];
  await Promise.all(Array.from({ length: parallel }, async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      const claim = await env.DB.prepare("UPDATE inventory SET title = 'Writing listing…' WHERE id = ? AND title = ''").bind(r.id).run();
      if (!claim.meta.changes) continue;
      const err = await writeListing(env, r.id).catch((e) => String(e));
      if (err) { console.error("listing", r.id, err); await env.DB.prepare("UPDATE inventory SET title = '' WHERE id = ? AND title = 'Writing listing…'").bind(r.id).run(); }
      else done++;
    }
  }));
  return done;
}

/** Rewrite in the background unless Brett has edited the listing himself. */
function autoWrite(c: { env: AppEnv["Bindings"]; executionCtx: { waitUntil(p: Promise<unknown>): void } }, id: string) {
  c.executionCtx.waitUntil((async () => {
    const r = await c.env.DB.prepare("SELECT title, listing_auto FROM inventory WHERE id = ?").bind(id).first<{ title: string; listing_auto: number }>();
    if (r && (!r.title || r.listing_auto)) {
      const err = await writeListing(c.env, id);
      if (err) console.error("listing", id, err);
    }
  })().catch((e) => console.error("listing", e)));
}

inventoryRoutes.post("/:id/write", canEdit, async (c) => {
  const err = await writeListing(c.env, c.req.param("id"));
  if (err) return c.json({ error: err }, err === "Not found." ? 404 : 502);
  return c.json(await one(c.env.DB, c.req.param("id")));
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
    await c.env.DB.prepare("INSERT INTO inventory (id, serial, lot, title, description, price_cents, soa_status, soa_url, condition, price_manual) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, serial, isInventoryLot(o.lot) ? o.lot : "", str(o.title, 200) ?? "", str(o.description, 8000) ?? "", price(o.price) ?? null, url ? "posted" : "none", url,
        String(o.condition ?? "").toLowerCase() === "used" ? "used" : "new", price(o.price) != null ? 1 : 0).run();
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


// ---------- Serial tag pictures (private: never listing photos, never posted) ----------

const SerialSchema = z.object({
  serial: z.string().describe("The serial number exactly as printed, e.g. ULB-305353-1224-092126. Empty if you can't read it."),
  confident: z.boolean().describe("true only if every character is clearly readable"),
});
const SERIAL_SYSTEM = `You read serial numbers off Premier Portable Buildings serial tags / stickers / stamped plates.
A serial looks like STYLE-NUMBER-SIZE-DATE with optional suffixes, for example ULB-305353-1224-092126, UC-288842E-1240-031826,
USUTX-277345-1016-092725-AWR. STYLE is letters (ULB, ULBC, UCLC, USLB, USLBC, UC, UCC, UPC, UG, UPG, UPLG, UUTX, USUTX, UPCS, UPGS, M…),
SIZE is width+length (816 = 8x16, 1224 = 12x24), DATE is MMDDYY. Copy it exactly as printed, letters uppercase, with dashes.
Don't guess characters you can't see: leave serial empty or set confident false.`;
const TAG_TYPES = ["image/jpeg", "image/png", "image/webp"];

async function readSerial(apiKey: string, bytes: ArrayBuffer, type: string): Promise<{ serial: string; confident: boolean }> {
  const client = new Anthropic({ apiKey, maxRetries: 2, timeout: 60_000 });
  const res = await client.messages.parse({
    model: "claude-haiku-5-5",
    max_tokens: 500,
    system: SERIAL_SYSTEM,
    output_config: { format: zodOutputFormat(SerialSchema) },
    messages: [{ role: "user", content: [
      { type: "image", source: { type: "base64", media_type: type as "image/jpeg", data: toBase64(bytes) } },
      { type: "text", text: "Read the serial number." },
    ] }],
  });
  const out = res.parsed_output as z.infer<typeof SerialSchema> | null;
  const serial = (out?.serial ?? "").trim().toUpperCase().replace(/\s+/g, "");
  return /^[A-Z]+-\d+[A-Z]?-\d{3,4}/.test(serial) ? { serial, confident: !!out?.confident } : { serial: "", confident: false };
}

interface TagRow { id: string; serial: string; confident: number; lot: string; item_id: string | null; error: string; created_at: string }
const toTag = (t: TagRow) => ({ id: t.id, serial: t.serial, confident: !!t.confident, lot: t.lot, itemId: t.item_id, error: t.error, photoUrl: `/api/inventory/tags/${t.id}/photo`, createdAt: t.created_at });

/** Another building already has this serial? */
async function serialTaken(db: D1Database, serial: string, exceptId: string | null) {
  const { results } = await db.prepare("SELECT id, serial FROM inventory WHERE serial != '' AND status IN ('available', 'sold')").all<{ id: string; serial: string }>();
  return results.find((o) => o.id !== exceptId && sameBuilding(o.serial, serial)) ?? null;
}

/**
 * The same building was added again with new pictures: the new pictures go on the building already in inventory (so its
 * serial, price and links stay), its old pictures are deleted, and the new copy is removed. If it was already posted,
 * it's marked "Pictures changed" so Sheds of Anniston and the Facebook draft get the new pictures. Returns the kept id.
 */
async function mergeIntoExisting(env: AppEnv["Bindings"], ctx: { waitUntil(p: Promise<unknown>): void }, newItemId: string, keepId: string): Promise<string> {
  const db = env.DB;
  const fresh = await db.prepare("SELECT lot, condition, details FROM inventory WHERE id = ?").bind(newItemId).first<{ lot: string; condition: string; details: string }>();
  if (!fresh) return keepId;
  const { results: old } = await db.prepare("SELECT id, r2_key FROM inventory_photos WHERE item_id = ?").bind(keepId).all<{ id: string; r2_key: string }>();
  await db.batch([
    db.prepare("DELETE FROM inventory_photos WHERE item_id = ?").bind(keepId),
    db.prepare("UPDATE inventory_photos SET item_id = ? WHERE item_id = ?").bind(keepId, newItemId),
    db.prepare("UPDATE inventory_tags SET item_id = NULL WHERE item_id = ?").bind(keepId),
    db.prepare("UPDATE inventory_tags SET item_id = ? WHERE item_id = ?").bind(keepId, newItemId),
    db.prepare(
      `UPDATE inventory SET lot = CASE WHEN ? <> '' THEN ? ELSE lot END, condition = ?, details = CASE WHEN ? <> '' THEN ? ELSE details END,
         photos_changed_at = CASE WHEN soa_status = 'posted' OR fb_status <> 'none' THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ELSE photos_changed_at END,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
    ).bind(fresh.lot, fresh.lot, fresh.condition, fresh.details, fresh.details, keepId),
    db.prepare("DELETE FROM inventory WHERE id = ?").bind(newItemId),
  ]);
  ctx.waitUntil(Promise.all(old.map((p) => env.FILES.delete(p.r2_key))).catch((e) => console.error("old photos", e)));
  return keepId;
}

/** Put a tag's serial on a building and check it against open tasks. */
async function assignTag(env: AppEnv["Bindings"], tagId: string, serial: string, itemId: string) {
  await env.DB.batch([
    env.DB.prepare("UPDATE inventory_tags SET item_id = NULL WHERE item_id = ? AND id != ?").bind(itemId, tagId),
    env.DB.prepare("UPDATE inventory_tags SET item_id = ? WHERE id = ?").bind(itemId, tagId),
    env.DB.prepare("UPDATE inventory SET serial = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").bind(serial, itemId),
  ]);
  await checkItemAgainstTasks(env, itemId).catch((e) => console.error("inventory", e));
}

/** The one building on this lot with no serial and the same size as the tag (null if none or more than one). */
async function autoMatch(db: D1Database, serial: string, lot: string): Promise<string | null> {
  const size = serialStyleSize(serial)?.size;
  if (!size) return null;
  const { results } = await db.prepare("SELECT * FROM inventory WHERE status = 'available' AND serial = '' AND (? = '' OR lot = ?)").bind(lot, lot).all<ItemRow>();
  const same = results.filter((r) => sizeFromTitle(r.title) === size || salesSize(r.serial).endsWith(size));
  if (same.length === 1) return same[0]!.id;
  // Several the same size: narrow by style words in the title.
  const style = (RETAIL_NAMES[serialStyleSize(serial)!.code] ?? "").toLowerCase();
  if (style && same.length > 1) {
    const words = (t: string) => ["side", "center", "lofted", "barn", "cabin", "garage", "utility", "cottage", "garden"].filter((w) => t.toLowerCase().includes(w)).join(" ");
    const byStyle = same.filter((r) => words(r.title) === words(style));
    if (byStyle.length === 1) return byStyle[0]!.id;
  }
  return null;
}

/**
 * Upload one serial tag picture. With itemId it belongs to that building; otherwise it's matched to the one building
 * on the lot with the same size, or waits in the tray for Brett to pick.
 */
inventoryRoutes.post("/tags", canEdit, async (c) => {
  if (!c.env.ANTHROPIC_API_KEY) return c.json({ error: "Claude isn't set up on the site." }, 400);
  const form = await c.req.formData();
  const f = form.get("photo");
  const itemId = typeof form.get("itemId") === "string" ? (form.get("itemId") as string) : "";
  const lotIn = form.get("lot");
  const lot = isInventoryLot(lotIn) ? lotIn : "";
  if (!f || typeof f === "string") return c.json({ error: "Pick a picture of the serial tag." }, 400);
  if (!TAG_TYPES.includes(f.type)) return c.json({ error: "Use a JPG or PNG picture (on iPhone, Settings > Camera > Formats > Most Compatible)." }, 400);
  if (f.size > 15 * 1024 * 1024) return c.json({ error: "That picture is over 15 MB." }, 400);
  if (itemId && !(await c.env.DB.prepare("SELECT id FROM inventory WHERE id = ?").bind(itemId).first())) return c.json({ error: "Not found." }, 404);
  const bytes = await f.arrayBuffer();
  const id = newId();
  const key = `inventory-tags/${id}`;
  await c.env.FILES.put(key, bytes, { httpMetadata: { contentType: f.type } });
  let read = { serial: "", confident: false };
  let error = "";
  try { read = await readSerial(c.env.ANTHROPIC_API_KEY, bytes, f.type); } catch (e) { error = e instanceof Error ? e.message : String(e); }
  if (!read.serial && !error) error = "Couldn't read a serial in this picture. Try closer, straight on, without glare.";
  await c.env.DB.prepare("INSERT INTO inventory_tags (id, r2_key, content_type, serial, confident, lot, error) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, key, f.type, read.serial, read.confident ? 1 : 0, lot, error.slice(0, 300)).run();
  let assignedTo: string | null = null;
  let note = "";
  if (read.serial) {
    const taken = await serialTaken(c.env.DB, read.serial, itemId || null);
    if (taken) note = "Another building already has this serial.";
    else {
      const target = itemId || (await autoMatch(c.env.DB, read.serial, lot));
      if (target) { await assignTag(c.env, id, read.serial, target); assignedTo = target; }
    }
  }
  const tag = await c.env.DB.prepare("SELECT * FROM inventory_tags WHERE id = ?").bind(id).first<TagRow>();
  return c.json({ tag: toTag(tag!), assignedTo, note });
});

/** The tray: tag pictures that aren't on a building yet. */
inventoryRoutes.get("/tags", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM inventory_tags WHERE item_id IS NULL ORDER BY created_at DESC LIMIT 200").all<TagRow>();
  return c.json({ tags: results.map(toTag) });
});

inventoryRoutes.get("/tags/:id/photo", async (c) => {
  const t = await c.env.DB.prepare("SELECT r2_key, content_type FROM inventory_tags WHERE id = ?").bind(c.req.param("id")).first<{ r2_key: string; content_type: string }>();
  if (!t) return c.json({ error: "Not found." }, 404);
  const obj = await c.env.FILES.get(t.r2_key);
  if (!obj) return c.json({ error: "Not found." }, 404);
  return new Response(obj.body, { headers: { "Content-Type": t.content_type, "Cache-Control": "private, max-age=86400" } });
});

/** Assign a tray tag to a building (optionally fixing the serial it read), or take it back off one (itemId null). */
inventoryRoutes.patch("/tags/:id", canEdit, async (c) => {
  const b = await c.req.json<{ itemId?: string | null; serial?: string }>().catch(() => ({} as { itemId?: string | null; serial?: string }));
  const tag = await c.env.DB.prepare("SELECT * FROM inventory_tags WHERE id = ?").bind(c.req.param("id")).first<TagRow>();
  if (!tag) return c.json({ error: "Not found." }, 404);
  const serial = (typeof b.serial === "string" ? b.serial : tag.serial).trim().toUpperCase().replace(/\s+/g, "");
  if (typeof b.serial === "string") await c.env.DB.prepare("UPDATE inventory_tags SET serial = ?, confident = 1, error = '' WHERE id = ?").bind(serial, tag.id).run();
  if (b.itemId === null) {
    // "Not this building": the serial comes back off the building, the tag goes back to the tray.
    if (tag.item_id) {
      await c.env.DB.batch([
        c.env.DB.prepare("UPDATE inventory SET serial = '', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND status = 'available'").bind(tag.item_id),
        c.env.DB.prepare("UPDATE inventory_tags SET item_id = NULL WHERE id = ?").bind(tag.id),
      ]);
    }
  } else if (typeof b.itemId === "string") {
    if (!serial) return c.json({ error: "Type the serial first; Claude couldn't read it." }, 400);
    const taken = await serialTaken(c.env.DB, serial, b.itemId);
    if (taken) return c.json({ error: `${serial} is already on another building.` }, 409);
    if (!(await c.env.DB.prepare("SELECT id FROM inventory WHERE id = ?").bind(b.itemId).first())) return c.json({ error: "Building not found." }, 404);
    await assignTag(c.env, tag.id, serial, b.itemId);
  } else if (tag.item_id && typeof b.serial === "string") {
    await assignTag(c.env, tag.id, serial, tag.item_id);
  }
  const t = await c.env.DB.prepare("SELECT * FROM inventory_tags WHERE id = ?").bind(tag.id).first<TagRow>();
  return c.json({ tag: toTag(t!) });
});

inventoryRoutes.delete("/tags/:id", canEdit, async (c) => {
  const t = await c.env.DB.prepare("SELECT r2_key FROM inventory_tags WHERE id = ?").bind(c.req.param("id")).first<{ r2_key: string }>();
  if (!t) return c.json({ error: "Not found." }, 404);
  await c.env.DB.prepare("DELETE FROM inventory_tags WHERE id = ?").bind(c.req.param("id")).run();
  await c.env.FILES.delete(t.r2_key).catch(() => {});
  return c.json({ ok: true });
});

// ---------- Discount boxes ----------

inventoryRoutes.put("/discounts", canEdit, async (c) => {
  const d = cleanDiscounts(await c.req.json().catch(() => ({})));
  await c.env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('salesDiscounts', ?)").bind(JSON.stringify(d)).run();
  return c.json(d);
});

// ---------- Find the serial in a building's pictures (the tag picture is then kept privately, not posted) ----------

const FindSerialSchema = z.object({
  serial: z.string().describe("The serial number exactly as printed on the tag, or empty if no tag is readable"),
  confident: z.boolean().describe("true only if every character is clearly readable"),
  tagPhoto: z.number().int().describe("Number of the photo that is a close-up of the serial tag (1-based), or 0 if none is"),
});

inventoryRoutes.post("/:id/find-serial", canEdit, async (c) => {
  if (!c.env.ANTHROPIC_API_KEY) return c.json({ error: "Claude isn't set up on the site." }, 400);
  const id = c.req.param("id");
  const { results: photos } = await c.env.DB.prepare("SELECT id, r2_key, content_type FROM inventory_photos WHERE item_id = ? ORDER BY sort, created_at LIMIT 12").bind(id).all<{ id: string; r2_key: string; content_type: string }>();
  const readable = photos.filter((p) => TAG_TYPES.includes(p.content_type));
  if (!readable.length) return c.json({ serial: "", confident: false, note: "No pictures to read." });
  const content: Anthropic.ContentBlockParam[] = [];
  for (const [n, p] of readable.entries()) {
    const obj = await c.env.FILES.get(p.r2_key);
    if (!obj) continue;
    content.push({ type: "text", text: `Photo ${n + 1}:` });
    content.push({ type: "image", source: { type: "base64", media_type: p.content_type as "image/jpeg", data: toBase64(await obj.arrayBuffer()) } });
  }
  content.push({ type: "text", text: "These are pictures of one building. Find its serial tag and read the serial number. Say which photo is the close-up of the tag." });
  let out: z.infer<typeof FindSerialSchema> | null = null;
  try {
    const client = new Anthropic({ apiKey: c.env.ANTHROPIC_API_KEY, maxRetries: 2, timeout: 90_000 });
    const res = await client.messages.parse({
      model: "claude-haiku-5-5",
      max_tokens: 600,
      system: SERIAL_SYSTEM,
      output_config: { format: zodOutputFormat(FindSerialSchema) },
      messages: [{ role: "user", content }],
    });
    out = res.parsed_output as z.infer<typeof FindSerialSchema> | null;
  } catch (e) {
    return c.json({ serial: "", confident: false, note: `Claude couldn't read it: ${e instanceof Error ? e.message : String(e)}` });
  }
  // The tag close-up comes out of the listing photos and is kept privately.
  const tagPhoto = out && out.tagPhoto >= 1 ? readable[out.tagPhoto - 1] : undefined;
  if (tagPhoto) {
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM inventory_photos WHERE id = ?").bind(tagPhoto.id),
      c.env.DB.prepare("INSERT INTO inventory_tags (id, r2_key, content_type, serial, confident, item_id) VALUES (?, ?, ?, ?, ?, ?)")
        .bind(newId(), tagPhoto.r2_key, tagPhoto.content_type, "", 0, id),
    ]);
  }
  const serial = (out?.serial ?? "").trim().toUpperCase().replace(/\s+/g, "");
  if (!/^[A-Z]+-\d+[A-Z]?-\d{3,4}/.test(serial)) { autoWrite(c, id); return c.json({ serial: "", confident: false, note: "Couldn't find a readable serial tag in the pictures. Type it in.", item: await one(c.env.DB, id) }); }
  const taken = await serialTaken(c.env.DB, serial, id);
  if (taken) {
    const kept = await c.env.DB.prepare("SELECT status, created_at FROM inventory WHERE id = ?").bind(taken.id).first<{ status: string; created_at: string }>();
    if (kept?.status === "available") {
      await mergeIntoExisting(c.env, c.executionCtx, id, taken.id);
      autoWrite(c, taken.id);
      return c.json({ serial, confident: !!out?.confident, merged: true, note: `Already in inventory (added ${kept.created_at.slice(5, 10).replace("-", "/")}): its old pictures were replaced with these.`, item: await one(c.env.DB, taken.id) });
    }
    autoWrite(c, id);
    return c.json({ serial, confident: false, note: `${serial} is already on a building marked sold. Check it and type the right one.`, item: await one(c.env.DB, id) });
  }
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE inventory SET serial = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").bind(serial, id),
    c.env.DB.prepare("UPDATE inventory_tags SET serial = ?, confident = ? WHERE item_id = ?").bind(serial, out?.confident ? 1 : 0, id),
  ]);
  await checkItemAgainstTasks(c.env, id).catch((e) => console.error("inventory", e));
  autoWrite(c, id);
  return c.json({ serial, confident: !!out?.confident, note: "", item: await one(c.env.DB, id) });
});

/** Delete every building on one lot (still on the lot, not sold) with its pictures. The page asks "are you sure" first. */
inventoryRoutes.post("/delete-lot", canEdit, async (c) => {
  const b = await c.req.json<{ lot?: unknown }>().catch(() => ({ lot: undefined }));
  const lot = b.lot === "" ? "" : isInventoryLot(b.lot) ? b.lot : null;
  if (lot === null) return c.json({ error: "Pick a lot." }, 400);
  const { results: items } = await c.env.DB.prepare("SELECT id FROM inventory WHERE lot = ? AND status = 'available'").bind(lot).all<{ id: string }>();
  for (const it of items) {
    const { results } = await c.env.DB.prepare(
      "SELECT r2_key FROM inventory_photos WHERE item_id = ? UNION ALL SELECT r2_key FROM inventory_tags WHERE item_id = ?",
    ).bind(it.id, it.id).all<{ r2_key: string }>();
    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM inventory_tags WHERE item_id = ?").bind(it.id),
      c.env.DB.prepare("DELETE FROM inventory_photos WHERE item_id = ?").bind(it.id),
      c.env.DB.prepare("DELETE FROM inventory WHERE id = ?").bind(it.id),
    ]);
    if (results.length) await c.env.FILES.delete(results.map((r) => r.r2_key)).catch(() => {});
  }
  return c.json({ deleted: items.length });
});
