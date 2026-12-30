// Lot inventory: buildings come in on INV hauls (with the driver's photos), go out when a job with their serial is
// expensed, and come off shedsofanniston.com (WordPress) by themselves when that's connected.
import { pricingSerial, sameBuilding, sizeFromSerial, sizeFromTitle, type InventoryItem } from "../shared/inventory";
import { retailPriceCents, salesSize } from "../shared/retailPrices";
import { autoPriceCents, cleanDiscounts, discountPct, modelYear, salesPrices, type Discounts } from "../shared/sales";
import { newId } from "./auth";
import type { Env } from "./env";

export interface ItemRow {
  id: string; serial: string; lot: string; details: string; price_cents: number | null; title: string; description: string;
  status: InventoryItem["status"]; soa_status: InventoryItem["soaStatus"]; soa_url: string; soa_post_id: number | null; soa_error: string;
  fb_status: InventoryItem["fbStatus"]; fb_at: string | null; photos_changed_at?: string | null; price_changed_at?: string | null;
  manual_style?: string; manual_size?: string; manual_year?: string; condition: "new" | "used"; price_manual: number; delivered_job_id: string | null; delivered_at: string | null; created_at: string;
  delivered_customer?: string | null;
}

export async function loadDiscounts(db: D1Database): Promise<Discounts> {
  const row = await db.prepare("SELECT value FROM settings WHERE key = 'salesDiscounts'").first<{ value: string }>();
  try { return cleanDiscounts(row ? JSON.parse(row.value) : undefined); } catch { return cleanDiscounts(undefined); }
}

/** The price this building sells for: Brett's typed price, or the retail sheet price minus its discount. */
/** The serial the price comes from (the real one, or one made from the style/size typed in). */
export const priceSerial = (r: ItemRow) => pricingSerial(r.serial, r.manual_style ?? "", r.manual_size ?? "", r.manual_year ?? "");

export function effectivePrice(r: ItemRow, d: Discounts) {
  const condition = r.condition === "used" ? "used" : "new";
  const ps = priceSerial(r);
  const sheet = retailPriceCents(ps);
  const pct = discountPct(ps, condition, d);
  const auto = autoPriceCents(sheet, pct);
  return { condition, sheet, pct, auto, cents: r.price_manual ? r.price_cents : auto } as const;
}

export function toItem(r: ItemRow, photos: { id: string }[], d: Discounts): InventoryItem {
  const ep = effectivePrice(r, d);
  const condition = ep.condition;
  const ps = priceSerial(r);
  const sp = salesPrices(ps, ep.cents, condition);
  return {
    id: r.id, serial: r.serial, size: salesSize(ps) || sizeFromSerial(r.serial) || sizeFromTitle(r.title), lot: r.lot, details: r.details, priceCents: ep.cents,
    manualStyle: r.manual_style ?? "", manualSize: r.manual_size ?? "", manualYear: r.manual_year ?? "",
    condition, sheetCents: ep.sheet, discountPct: ep.pct, autoCents: ep.auto, priceManual: !!r.price_manual,
    modelYear: r.serial ? modelYear(r.serial) : (r.manual_year || null),
    downCents: sp.downCents, monthlyCents: sp.monthlyCents,
    title: r.title, description: r.description, status: r.status, soaStatus: r.soa_status, soaUrl: r.soa_url, soaError: r.soa_error,
    fbStatus: r.fb_status, fbAt: r.fb_at, photosChanged: !!r.photos_changed_at, priceChanged: !!r.price_changed_at, deliveredAt: r.delivered_at, deliveredCustomer: r.delivered_customer ?? null,
    photos: photos.map((p) => ({ id: p.id, url: `/api/inventory/photos/${p.id}` })), tag: null, createdAt: r.created_at,
  };
}

/** The lot a driver's "taken to" answer means, if it's one of Brett's lots. */
export function inventoryLotOf(text: string | null | undefined): string | null {
  const t = (text ?? "").toLowerCase();
  if (/hollis|heflin/.test(t)) return "hollis";
  if (/piedmont/.test(t)) return "piedmont";
  if (/glencoe/.test(t)) return "glencoe";
  if (/anniston|jeff key|brett key/.test(t)) return "anniston";
  return null;
}

/** The inventory building with this serial, looking only at the given statuses (first status listed wins). */
async function findBySerial(db: D1Database, serial: string, statuses: InventoryItem["status"][] = ["available"]): Promise<ItemRow | null> {
  if (!serial.trim()) return null;
  const { results } = await db.prepare(`SELECT * FROM inventory WHERE serial != '' AND status IN (${statuses.map(() => "?").join(",")})`).bind(...statuses).all<ItemRow>();
  for (const s of statuses) {
    const hit = results.find((r) => r.status === s && sameBuilding(r.serial, serial));
    if (hit) return hit;
  }
  return null;
}

/** Jobs that take a building OFF the lot to a customer (an INV haul or repo brings one in instead). */
const takesBuildingOut = (jobType: string) => !["inv_haul", "repo", "attempted_repo", "delivery_attempt"].includes(jobType);

/** Sold (a task came in for it) or delivered: off the lot, so take it down everywhere it's listed. */
async function markGone(env: Env, item: ItemRow, jobId: string, status: "sold" | "delivered"): Promise<void> {
  const listed = item.soa_status === "posted";
  await env.DB.prepare(
    `UPDATE inventory SET status = ?, delivered_job_id = ?,
       delivered_at = CASE WHEN ? = 'delivered' THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ELSE delivered_at END,
       soa_status = CASE WHEN soa_status = 'posted' THEN 'remove' ELSE soa_status END, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
  ).bind(status, jobId, status, item.id).run();
  if (listed) await takeDownSoa(env, item.id).catch(() => {});
}

/**
 * A task came in (created, imported, from an inquiry, or its serial was filled in later). If it's for a building on
 * Brett's lots, the building is sold: it comes off Sheds of Anniston and Facebook now, not when it's delivered.
 */
export async function inventoryOnTasks(env: Env, jobIds: string[]): Promise<void> {
  for (const id of jobIds) {
    const job = await env.DB.prepare("SELECT id, job_type, serial FROM jobs WHERE id = ?").bind(id).first<{ id: string; job_type: string; serial: string | null }>();
    if (!job?.serial?.trim() || !takesBuildingOut(job.job_type)) continue;
    const item = await findBySerial(env.DB, job.serial);
    if (item) await markGone(env, item, job.id, "sold");
  }
}

/** Morning safety net: any open task whose serial matches a building still showing as on the lot. */
export async function sweepInventoryTasks(env: Env): Promise<void> {
  const { n } = (await env.DB.prepare("SELECT COUNT(*) AS n FROM inventory WHERE status = 'available' AND serial != ''").first<{ n: number }>()) ?? { n: 0 };
  if (!n) return;
  const { results } = await env.DB.prepare(
    "SELECT id FROM jobs WHERE serial IS NOT NULL AND serial != '' AND created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-90 days')",
  ).all<{ id: string }>();
  await inventoryOnTasks(env, results.map((r) => r.id));
}

/** The task was deleted: a building it had marked sold goes back on the lot (and gets reposted). */
export async function inventoryOnJobDeleted(env: Env, jobId: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE inventory SET status = 'available', delivered_job_id = NULL,
       soa_status = CASE soa_status WHEN 'removed' THEN 'none' WHEN 'remove' THEN 'posted' ELSE soa_status END,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE status = 'sold' AND delivered_job_id = ?`,
  ).bind(jobId).run();
}

interface JobLite { id: string; job_type: string; serial: string; building: string; lot_taken_to: string | null; customer_name: string }

/**
 * Called when a job is expensed (submitted). An INV haul or a repo onto one of Brett's lots adds the building (with the
 * driver's photos) to Inventory; any other job with an inventory serial means that building left the lot.
 */
export async function inventoryOnExpense(env: Env, job: JobLite): Promise<void> {
  if (job.job_type === "delivery_attempt" || job.job_type === "attempted_repo") return;
  const comesIn = job.job_type === "inv_haul" || job.job_type === "repo";
  const toLot = comesIn ? inventoryLotOf(job.lot_taken_to) : null;
  if (job.job_type === "repo" && !toLot) return; // a repo taken somewhere else isn't on Brett's lots
  if (!job.serial.trim() && !toLot) return;
  const existing = job.serial.trim()
    ? await findBySerial(env.DB, job.serial, toLot ? ["available", "sold", "delivered", "archived"] : ["sold", "available"])
    : null;
  if (toLot) {
    const repoNote = job.job_type === "repo" ? `Repo from ${job.customer_name || "customer"}` : "";
    if (existing) {
      // Moved between Brett's own lots, or a building that went out came back (repo): same building, back on the lot.
      await env.DB.prepare(
        `UPDATE inventory SET lot = ?, status = 'available', condition = CASE WHEN ? <> '' THEN 'used' ELSE condition END, delivered_job_id = NULL, delivered_at = NULL,
           soa_status = CASE soa_status WHEN 'removed' THEN 'none' WHEN 'remove' THEN 'posted' ELSE soa_status END,
           details = CASE WHEN ? <> '' AND instr(details, ?) = 0 THEN trim(details || char(10) || ?) ELSE details END,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
      ).bind(toLot, repoNote, repoNote, repoNote, repoNote, existing.id).run();
      return;
    }
    const id = newId();
    const details = [repoNote, job.building ? `Building: ${job.building}` : ""].filter(Boolean).join("\n");
    const used = job.job_type === "repo";
    await env.DB.prepare("INSERT INTO inventory (id, serial, lot, details, condition) VALUES (?, ?, ?, ?, ?)")
      .bind(id, job.serial.trim().toUpperCase(), toLot, details, used ? "used" : "new").run();
    // Copy the driver's photos (copies, so deleting the job's photos never touches these).
    const { results: photos } = await env.DB.prepare("SELECT r2_key, content_type FROM job_photos WHERE job_id = ? ORDER BY created_at").bind(job.id).all<{ r2_key: string; content_type: string }>();
    let sort = 0;
    for (const p of photos.slice(0, 20)) {
      const obj = await env.FILES.get(p.r2_key);
      if (!obj) continue;
      const pid = newId();
      const key = `inventory/${id}/${pid}`;
      await env.FILES.put(key, obj.body, { httpMetadata: { contentType: p.content_type } });
      await env.DB.prepare("INSERT INTO inventory_photos (id, item_id, r2_key, content_type, sort) VALUES (?, ?, ?, ?, ?)").bind(pid, id, key, p.content_type, sort++).run();
    }
    return;
  }
  if (!existing || !takesBuildingOut(job.job_type)) return;
  // Delivered: off the lot for good (usually already taken down when the task came in).
  await markGone(env, existing, job.id, "delivered");
}

// ---------- WordPress (shedsofanniston.com) ----------

export const wpReady = (env: Env) => !!(env.WP_USER && env.WP_APP_PASSWORD);
const wpBase = (env: Env) => (env.SOA_URL || "https://shedsofanniston.com").replace(/\/+$/, "");
const wpAuth = (env: Env) => `Basic ${btoa(`${env.WP_USER}:${(env.WP_APP_PASSWORD ?? "").replace(/\s+/g, "")}`)}`;

export async function wpFetch(env: Env, path: string, init: RequestInit = {}): Promise<Response> {
  return fetch(`${wpBase(env)}/wp-json${path}`, { ...init, headers: { Authorization: wpAuth(env), "Content-Type": "application/json", ...(init.headers ?? {}) } });
}

export async function soaPostType(db: D1Database): Promise<string | null> {
  const r = await db.prepare("SELECT value FROM settings WHERE key = 'soaPostType'").first<{ value: string }>();
  return r?.value || null;
}

/** The WordPress post id behind a listing link, found by its slug. */
async function resolvePostId(env: Env, type: string, url: string): Promise<number | null> {
  const p = /[?&]p=(\d+)/.exec(url);
  if (p) return Number(p[1]);
  const slug = url.replace(/[?#].*$/, "").replace(/\/+$/, "").split("/").pop();
  if (!slug) return null;
  const res = await wpFetch(env, `/wp/v2/${type}?slug=${encodeURIComponent(slug)}&status=any&_fields=id`);
  if (!res.ok) throw new Error(`WordPress said ${res.status} looking up the listing`);
  const list = (await res.json()) as { id: number }[];
  return list[0]?.id ?? null;
}

/** Unpublish a delivered building's listing (set it to Draft, never deleted). Leaves it in "Take down" if it can't. */
export async function takeDownSoa(env: Env, itemId: string): Promise<string> {
  const item = await env.DB.prepare("SELECT * FROM inventory WHERE id = ?").bind(itemId).first<ItemRow>();
  if (!item) return "not found";
  if (!wpReady(env)) return "WordPress isn't connected";
  const type = await soaPostType(env.DB);
  const fail = async (msg: string) => { await env.DB.prepare("UPDATE inventory SET soa_error = ? WHERE id = ?").bind(msg.slice(0, 300), itemId).run(); return msg; };
  if (!type) return fail("Pick which WordPress listing type holds your buildings (Inventory → WordPress).");
  try {
    const id = item.soa_post_id ?? (item.soa_url ? await resolvePostId(env, type, item.soa_url) : null);
    if (!id) return fail("Couldn't find this listing on Sheds of Anniston. Paste its link, or take it down by hand.");
    // Deleted = moved to WordPress's Trash (it can still be restored from there for 30 days).
    const res = await wpFetch(env, `/wp/v2/${type}/${id}`, { method: "DELETE" });
    if (!res.ok) return fail(`WordPress said ${res.status}: ${(await res.text()).slice(0, 160)}`);
    await env.DB.prepare("UPDATE inventory SET soa_status = 'removed', soa_post_id = ?, soa_error = '', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").bind(id, itemId).run();
    return "removed";
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}

/** Morning safety net: retry any delivered building still waiting to come down. */
export async function retryTakeDowns(env: Env): Promise<void> {
  if (!wpReady(env)) return;
  const { results } = await env.DB.prepare("SELECT id FROM inventory WHERE soa_status = 'remove'").all<{ id: string }>();
  for (const r of results) await takeDownSoa(env, r.id).catch(() => {});
}

/** A serial was just filled in on a building: if an open task already has that serial, the building is sold. */
export async function checkItemAgainstTasks(env: Env, itemId: string): Promise<void> {
  const item = await env.DB.prepare("SELECT * FROM inventory WHERE id = ?").bind(itemId).first<ItemRow>();
  if (!item || item.status !== "available" || !item.serial.trim()) return;
  const { results } = await env.DB.prepare(
    `SELECT id, job_type, serial, stage FROM jobs WHERE serial IS NOT NULL AND serial != ''
       AND created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-120 days') ORDER BY created_at DESC`,
  ).all<{ id: string; job_type: string; serial: string; stage: string }>();
  const job = results.find((j) => takesBuildingOut(j.job_type) && sameBuilding(j.serial, item.serial));
  if (!job) return;
  await markGone(env, item, job.id, job.stage === "submitted" || job.stage === "approved" ? "delivered" : "sold");
}
