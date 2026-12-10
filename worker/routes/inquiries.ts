import { Hono } from "hono";
import type { MoveInquiry } from "../../shared/domain";
import { newId, requirePermission } from "../auth";
import type { AppEnv } from "../env";
import { notifyLater } from "../notify";
import { inventoryOnTasks } from "../inventory";
import { ctxOf } from "./import";

// Private-move quote requests from the public site, and the office's list of them.

const MAX_PHOTOS = 8;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const IMAGE = /^image\/(jpeg|png|webp|heic|heif)$/;
const STATUSES = new Set(["new", "quoted", "booked", "declined"]);

const clip = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const intOrNull = (v: unknown) => { const n = parseInt(String(v ?? ""), 10); return Number.isFinite(n) && n > 0 && n < 100 ? n : null; };

/** Public: POST /api/public/inquiries (multipart form with up to 8 photos). */
export const publicInquiryRoutes = new Hono<AppEnv>();

publicInquiryRoutes.post("/", async (c) => {
  const ip = c.req.header("cf-connecting-ip") ?? "local";
  if (c.env.LOGIN_LIMITER) {
    const { success } = await c.env.LOGIN_LIMITER.limit({ key: `inquiry:${ip}` });
    if (!success) return c.json({ error: "Too many requests. Please wait a minute and try again." }, 429);
  }
  const form = await c.req.formData().catch(() => null);
  if (!form) return c.json({ error: "Please fill out the form." }, 400);
  // Spam trap: a hidden field people never see. Bots fill it in.
  if (clip(form.get("website"), 200)) return c.json({ ok: true });
  const f = (k: string, max = 300) => clip(form.get(k), max);
  const name = f("name", 120), phone = f("phone", 40), pickup = f("pickupAddress"), dropoff = f("dropoffAddress");
  if (!name || !phone || !pickup || !dropoff) return c.json({ error: "Please fill in your name, phone, and both addresses." }, 400);
  if (phone.replace(/\D/g, "").length < 10) return c.json({ error: "Please enter a phone number we can call (10 digits)." }, 400);
  const files = form.getAll("photos").filter((x): x is File => x instanceof File && x.size > 0).slice(0, MAX_PHOTOS);
  if (!files.length) return c.json({ error: "Please add at least one photo of the building." }, 400);
  for (const file of files) {
    if (!IMAGE.test(file.type)) return c.json({ error: "Photos must be JPG, PNG or HEIC." }, 400);
    if (file.size > MAX_PHOTO_BYTES) return c.json({ error: "One of the photos is too large (10 MB max)." }, 400);
  }
  const date = f("preferredDate", 10);
  const id = newId();
  await c.env.DB.prepare(
    `INSERT INTO move_inquiries (id, name, phone, email, pickup_address, dropoff_address, building_width, building_length, building_style,
       sitting_on, access_notes, preferred_date, notes, heard_from) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).bind(id, name, phone, f("email", 160), pickup, dropoff, intOrNull(form.get("width")), intOrNull(form.get("length")), f("style", 60),
    f("sittingOn", 60), f("accessNotes", 2000), /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : null, f("notes", 2000), f("heardFrom", 120)).run();
  for (const file of files) {
    const pid = newId();
    const key = `inquiries/${id}/${pid}`;
    await c.env.FILES.put(key, file.stream(), { httpMetadata: { contentType: file.type } });
    await c.env.DB.prepare("INSERT INTO inquiry_photos (id, inquiry_id, r2_key, content_type) VALUES (?, ?, ?, ?)").bind(pid, id, key, file.type).run();
  }
  c.executionCtx.waitUntil(textAlert(c.env, { name, phone, pickup, dropoff, width: intOrNull(form.get("width")), length: intOrNull(form.get("length")), style: f("style", 60), photos: files.length }));
  return c.json({ ok: true });
});

/** Short text (fits one SMS) to the office phone through the carrier's email-to-text address. Never throws. */
async function textAlert(env: AppEnv["Bindings"], q: { name: string; phone: string; pickup: string; dropoff: string; width: number | null; length: number | null; style: string; photos: number }) {
  if (!env.ALERT_EMAIL || !env.ALERT_TO) return;
  const town = (a: string) => a.split(",").map((x) => x.trim()).filter(Boolean).slice(-2, -1)[0] ?? a.slice(0, 20);
  const size = q.width && q.length ? `${q.width}x${q.length} ` : "";
  const text = `New quote: ${q.name} ${q.phone}. ${size}${q.style || "building"}, ${town(q.pickup)} to ${town(q.dropoff)}. midsouthsheds.com/moves`.slice(0, 300);
  try {
    await env.ALERT_EMAIL.send({ from: { email: "quotes@midsouthsheds.com", name: "Mid South" }, to: env.ALERT_TO, subject: "New quote", text });
  } catch (e) {
    console.error("quote text alert failed", e);
  }
}

/** Office (scheduler and owners). */
export const inquiryRoutes = new Hono<AppEnv>();
inquiryRoutes.use("*", requirePermission("editSchedule"));

interface Row {
  id: string; name: string; phone: string; email: string; pickup_address: string; dropoff_address: string;
  building_width: number | null; building_length: number | null; building_style: string; sitting_on: string; access_notes: string;
  preferred_date: string | null; notes: string; heard_from: string; status: string; quote_cents: number | null; office_notes: string;
  job_id: string | null; created_at: string; updated_at: string;
}

async function toInquiry(db: D1Database, r: Row): Promise<MoveInquiry> {
  const { results } = await db.prepare("SELECT id FROM inquiry_photos WHERE inquiry_id = ? ORDER BY created_at").bind(r.id).all<{ id: string }>();
  return {
    id: r.id, name: r.name, phone: r.phone, email: r.email, pickupAddress: r.pickup_address, dropoffAddress: r.dropoff_address,
    width: r.building_width, length: r.building_length, style: r.building_style, sittingOn: r.sitting_on, accessNotes: r.access_notes,
    preferredDate: r.preferred_date, notes: r.notes, heardFrom: r.heard_from, status: r.status as MoveInquiry["status"],
    quoteCents: r.quote_cents, officeNotes: r.office_notes, jobId: r.job_id, createdAt: r.created_at,
    photos: results.map((p) => `/api/inquiries/photo/${p.id}`),
  };
}

/** Send a test text so the office can confirm alerts reach the phone. */
inquiryRoutes.post("/test-alert", async (c) => {
  if (!c.env.ALERT_EMAIL || !c.env.ALERT_TO) return c.json({ error: "Text alerts aren't set up." }, 400);
  try {
    await c.env.ALERT_EMAIL.send({ from: { email: "quotes@midsouthsheds.com", name: "Mid South" }, to: c.env.ALERT_TO, subject: "Test", text: "Test from midsouthsheds.com: quote request texts are working." });
    return c.json({ ok: true, to: c.env.ALERT_TO.replace(/@.*/, "") });
  } catch (e) {
    console.error("test alert failed", e);
    return c.json({ error: `Cloudflare couldn't send it: ${e instanceof Error ? e.message : String(e)}` }, 502);
  }
});

inquiryRoutes.get("/", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM move_inquiries ORDER BY CASE status WHEN 'new' THEN 0 WHEN 'quoted' THEN 1 WHEN 'booked' THEN 2 ELSE 3 END, created_at DESC LIMIT 300").all<Row>();
  return c.json(await Promise.all(results.map((r) => toInquiry(c.env.DB, r))));
});

inquiryRoutes.get("/photo/:pid", async (c) => {
  const p = await c.env.DB.prepare("SELECT r2_key, content_type FROM inquiry_photos WHERE id = ?").bind(c.req.param("pid")).first<{ r2_key: string; content_type: string }>();
  if (!p) return c.json({ error: "Not found." }, 404);
  const obj = await c.env.FILES.get(p.r2_key);
  if (!obj) return c.json({ error: "Not found." }, 404);
  return new Response(obj.body, { headers: { "content-type": p.content_type, "cache-control": "private, max-age=86400" } });
});

inquiryRoutes.patch("/:id", async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (b.status !== undefined) { if (!STATUSES.has(b.status)) return c.json({ error: "Bad status." }, 400); sets.push("status = ?"); vals.push(b.status); }
  if (b.quote !== undefined) {
    const n = b.quote === null || b.quote === "" ? null : Math.round(Number(String(b.quote).replace(/[$,]/g, "")) * 100);
    if (n !== null && !(n >= 0)) return c.json({ error: "Quote must be dollars." }, 400);
    sets.push("quote_cents = ?"); vals.push(n);
  }
  if (typeof b.officeNotes === "string") { sets.push("office_notes = ?"); vals.push(b.officeNotes.slice(0, 2000)); }
  if (!sets.length) return c.json({ error: "Nothing to change." }, 400);
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')");
  const res = await c.env.DB.prepare(`UPDATE move_inquiries SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, c.req.param("id")).run();
  if (!res.meta.changes) return c.json({ error: "Not found." }, 404);
  const row = await c.env.DB.prepare("SELECT * FROM move_inquiries WHERE id = ?").bind(c.req.param("id")).first<Row>();
  return c.json(await toInquiry(c.env.DB, row!));
});

/** Booked: put it in the pipeline as a Private Move job (quote kept office-only as the balance). */
inquiryRoutes.post("/:id/to-job", async (c) => {
  const r = await c.env.DB.prepare("SELECT * FROM move_inquiries WHERE id = ?").bind(c.req.param("id")).first<Row>();
  if (!r) return c.json({ error: "Not found." }, 404);
  if (r.job_id) return c.json({ error: "Already in the pipeline." }, 400);
  const size = r.building_width && r.building_length ? `${r.building_width}x${r.building_length}` : "";
  const building = [size, r.building_style].filter(Boolean).join(" ");
  const notes = [
    `Private move. Pick up: ${r.pickup_address}`,
    `Deliver to: ${r.dropoff_address}`,
    r.sitting_on && `Sitting on: ${r.sitting_on}`,
    r.access_notes && `Access: ${r.access_notes}`,
    r.preferred_date && `Customer prefers: ${r.preferred_date}`,
    r.notes && `Customer notes: ${r.notes}`,
  ].filter(Boolean).join("\n");
  const jobId = newId();
  const user = c.get("user");
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO jobs (id, customer_name, address, city, phone, email, serial, building, balance_cents, job_type, office_notes, sort_order, source, created_by)
       VALUES (?, ?, ?, '', ?, ?, '', ?, ?, 'private_move', ?, (SELECT COALESCE(MAX(sort_order), 0) + 10 FROM jobs WHERE stage = 'pipeline'), 'website', ?)`,
    ).bind(jobId, r.name, r.pickup_address, r.phone, r.email ?? "", building, r.quote_cents, notes, user.id),
    c.env.DB.prepare("INSERT INTO job_events (id, job_id, user_id, kind, detail) VALUES (?, ?, ?, 'created', ?)").bind(newId(), jobId, user.id, "Booked from a website quote request"),
    c.env.DB.prepare("UPDATE move_inquiries SET status = 'booked', job_id = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").bind(jobId, r.id),
  ]);
  notifyLater(c.env, ctxOf(c), [jobId]);
  c.executionCtx.waitUntil(inventoryOnTasks(c.env, [jobId]).catch((e) => console.error("inventory", e)));
  const row = await c.env.DB.prepare("SELECT * FROM move_inquiries WHERE id = ?").bind(r.id).first<Row>();
  return c.json(await toInquiry(c.env.DB, row!));
});

inquiryRoutes.delete("/:id", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT r2_key FROM inquiry_photos WHERE inquiry_id = ?").bind(c.req.param("id")).all<{ r2_key: string }>();
  await c.env.DB.prepare("DELETE FROM move_inquiries WHERE id = ?").bind(c.req.param("id")).run();
  for (const p of results) await c.env.FILES.delete(p.r2_key).catch(() => {});
  return c.json({ ok: true });
});
