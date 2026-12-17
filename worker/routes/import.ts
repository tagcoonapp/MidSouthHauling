import { Hono } from "hono";
import { JOB_TYPE_LABELS, MOODY_SHOP_LOT, baseCustomerName, holdsForShop, isShopBuildLot, lotFromName } from "../../shared/domain";
import { importMoody, nameKey, normSerialKey, parseImport, type ImportRow } from "../../shared/import";
import { newId, requirePermission } from "../auth";
import type { AppEnv } from "../env";
import { notifyLater } from "../notify";
import { inventoryOnTasks } from "../inventory";

/** Hono throws when there is no execution context (tests). */
export const ctxOf = (c: { executionCtx: { waitUntil(p: Promise<unknown>): void } }) => { try { return c.executionCtx; } catch { return undefined; } };

export const importRoutes = new Hono<AppEnv>();
importRoutes.use("*", requirePermission("editSchedule"));

type Status = "new" | "update" | "exists" | "duplicate_in_list" | "skipped";
export interface ImportPreviewRow extends ImportRow { status: Status; reason: string }

interface Existing {
  id: string; customer_name: string; city: string; serial: string; stage: string; job_type: string;
  scheduled_date: string | null; created_at: string; missing_from_netsuite_at: string | null;
  address: string; phone: string; email: string; tlo_notes: string; balance_cents: number | null;
}

export interface MissingJob { id: string; customerName: string; jobType: string; stage: string; scheduledDate: string | null; serial: string; createdAt: string }

/** Blank fields on a job already on the site that this import can fill in. Never overwrites anything. */
function fillsFor(e: Existing, r: ImportRow): Record<string, string | number> {
  if (e.stage !== "pipeline" && e.stage !== "scheduled") return {};
  const f: Record<string, string | number> = {};
  if (!e.address.trim() && r.address.trim()) f.address = r.address.trim().slice(0, 500);
  if (!e.city.trim() && r.city.trim()) f.city = r.city.trim().slice(0, 80);
  if (!e.phone.trim() && r.phone.trim()) f.phone = r.phone.trim().slice(0, 40);
  if (!(e.email ?? "").trim() && r.email.trim()) f.email = r.email.trim().slice(0, 200);
  if (!e.tlo_notes.trim() && r.tlo.trim()) f.tlo_notes = r.tlo.trim().slice(0, 3000);
  if (e.balance_cents === null && r.balanceCents !== null) f.balance_cents = r.balanceCents;
  if (!e.serial.trim() && r.serial.trim()) f.serial = r.serial.trim().slice(0, 60);
  // A placeholder from a task email has just the customer's name: take NetSuite's name with the lot.
  if (!e.customer_name.includes("|") && r.customerName.includes("|")) f.customer_name = r.customerName.slice(0, 160);
  return f;
}
const FIELD_WORDS: Record<string, string> = { address: "address", city: "city", phone: "phone", email: "email", tlo_notes: "TLO addresses", balance_cents: "balance", serial: "serial", customer_name: "lot" };

/**
 * For Claude in Chrome, before it reads NetSuite: the open jobs already on the site, so it only copies their list row
 * instead of opening each record and its paperwork. Jobs that still need a full look are listed separately.
 */
importRoutes.get("/known", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT j.customer_name, j.serial, j.job_type, j.address, j.phone, j.email, j.import_checked_at
     FROM jobs j WHERE j.stage IN ('pipeline','scheduled','submitted')
        OR (j.stage = 'approved' AND NOT EXISTS (SELECT 1 FROM expenses x WHERE x.job_id = j.id AND x.entered_at IS NOT NULL))
     ORDER BY j.customer_name`,
  ).all<{ customer_name: string; serial: string; job_type: string; address: string; phone: string; email: string | null; import_checked_at: string | null }>();
  const needs = (r: (typeof results)[number]) => {
    if (r.import_checked_at || r.job_type === "inv_haul") return []; // INV hauls go lot to lot: no customer address or phone
    const m: string[] = [];
    if (!r.serial.trim()) m.push("serial");
    if (!r.address.trim()) m.push("address");
    if (!r.phone.trim()) m.push("phone");
    if (r.job_type !== "repo" && r.job_type !== "attempted_repo" && r.job_type !== "inv_haul" && !(r.email ?? "").trim()) m.push("email");
    return m;
  };
  const line = (r: (typeof results)[number]) => `${r.serial || "(no serial)"} | ${baseCustomerName(r.customer_name)}`;
  const look = results.filter((r) => needs(r).length);
  const known = results.filter((r) => !needs(r).length);
  const text = [
    `JOBS ALREADY ON THE SITE (${known.length}). For these, DON'T open the record or paperwork. Just include the entry with`,
    `status, customerName, serial, balance and jobType as shown in NetSuite's list:`,
    ...known.map(line),
    "",
    `ON THE SITE BUT STILL MISSING INFO (${look.length}). Open these like a new job and fill in what's missing:`,
    ...look.map((r) => `${line(r)} | missing: ${needs(r).join(", ")}`),
  ].join("\n");
  return c.text(text);
});

/**
 * Preview (commit=false) or apply (commit=true) jobs read from NetSuite.
 * New jobs are added; jobs already on the site get only their blank fields filled in (address, city, phone, TLO, balance).
 */
importRoutes.post("/", async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const text = typeof b.text === "string" ? b.text : "";
  if (text.length > 400_000) return c.json({ error: "That's too much text at once. Import in smaller batches." }, 400);
  const { rows, bad } = parseImport(text);
  if (!rows.length) return c.json({ error: bad.length ? "Couldn't read any jobs from that." : "Paste the jobs first.", bad }, 400);
  if (rows.length > 300) return c.json({ error: "Up to 300 jobs at a time." }, 400);

  const { results: existing } = await c.env.DB.prepare(
    `SELECT j.id, j.customer_name, j.city, j.serial, j.stage, j.job_type, j.scheduled_date, j.created_at, j.missing_from_netsuite_at, j.address, j.phone, j.email, j.tlo_notes, j.balance_cents,
       (SELECT MAX(entered_at) FROM expenses x WHERE x.job_id = j.id) AS entered_at
     FROM jobs j ORDER BY j.created_at DESC`,
  ).all<Existing & { entered_at: string | null }>();
  // A serial match only means "same task" while that job is still open here, or approved but not yet entered in NetSuite.
  // A finished, entered job with the same serial is new work on the same building (a repo of a delivered building, a resale…).
  const bySerial = new Map<string, Existing & { entered_at: string | null }>();
  for (const e of existing) {
    const k = normSerialKey(e.serial);
    if (!k || bySerial.has(k)) continue;
    const open = e.stage === "pipeline" || e.stage === "scheduled" || e.stage === "submitted" || (e.stage === "approved" && !e.entered_at);
    if (open) bySerial.set(k, e);
  }
  const byName = new Map<string, Existing>();
  for (const e of existing) {
    if (e.stage !== "pipeline" && e.stage !== "scheduled") continue;
    const k = `${nameKey(baseCustomerName(e.customer_name))}|${nameKey(e.city)}`;
    if (!byName.has(k)) byName.set(k, e);
  }
  // Placeholders from task emails have no city yet: match those on the name alone.
  const byNameNoCity = new Map<string, Existing>();
  for (const e of existing) {
    if ((e.stage !== "pipeline" && e.stage !== "scheduled") || e.city.trim() || normSerialKey(e.serial)) continue;
    const k = nameKey(baseCustomerName(e.customer_name));
    if (!byNameNoCity.has(k)) byNameNoCity.set(k, e);
  }

  const seen = new Set<string>();
  const matched = new Set<string>();
  const updates: { id: string; fills: Record<string, string | number> }[] = [];
  const preview: ImportPreviewRow[] = rows.map((r) => {
    const sk = normSerialKey(r.serial);
    // Without a serial, match on name + city + lot: one customer can have buildings from two different lots.
    const key = sk || `${nameKey(baseCustomerName(r.customerName))}|${nameKey(r.city)}|${nameKey(r.lot ?? "")}`;
    // INV Hauls don't go in the pipeline: they're put straight on the calendar by hand.
    if (r.isRepair) return { ...r, status: "skipped", reason: "Repair job: stays in NetSuite" };
    if (r.jobType === "inv_haul") return { ...r, status: "skipped", reason: r.notStarted ? "INV Haul in Not Started: ignored" : "INV Haul: add it on the calendar" };
    if (seen.has(key)) return { ...r, status: "duplicate_in_list", reason: "Listed twice" };
    seen.add(key);
    const byNameHit = byName.get(`${nameKey(baseCustomerName(r.customerName))}|${nameKey(r.city)}`) ?? byNameNoCity.get(nameKey(baseCustomerName(r.customerName)));
    // A name match only counts when the lots don't disagree (two buildings, two lots = two jobs) and, if both have
    // serials, the serials are the same building.
    // A shop build renamed to "Moody Shop Build" is still the same task as NetSuite's "South Fulton" (or Toccoa, Mize) one.
    const lotOf = (name: string) => { const l = lotFromName(name); return nameKey(isShopBuildLot(l) || l === MOODY_SHOP_LOT ? "shop" : l); };
    const nameOk = byNameHit && (!r.lot || !lotOf(byNameHit.customer_name) || lotOf(byNameHit.customer_name) === lotOf(`x | ${r.lot}`))
      && (!sk || !normSerialKey(byNameHit.serial));
    // Same building but a different kind of job (e.g. a repo after a delivery) is a new task.
    const serialHit = sk ? bySerial.get(sk) : undefined;
    const sameKind = (a: string, b: string) => a === b || (["repo", "attempted_repo"].includes(a) && ["repo", "attempted_repo"].includes(b));
    const serialMatch = serialHit && (serialHit.stage !== "approved" || sameKind(serialHit.job_type, r.jobType)) ? serialHit : undefined;
    const match = sk ? serialMatch ?? (nameOk ? byNameHit : undefined) : nameOk ? byNameHit : undefined;
    if (!match) {
      if (!r.notStarted) return { ...r, status: "new", reason: "" };
      if (r.jobType === "shop_build" || holdsForShop(r.jobType, r.customerName)) return { ...r, status: "new", reason: "Not Started: goes to Shop builds" };
      return { ...r, status: "new", reason: `Not Started in NetSuite but typed ${JOB_TYPE_LABELS[r.jobType]}: check it` };
    }
    matched.add(match.id);
    const fills = fillsFor(match, r);
    if (Object.keys(fills).length) {
      updates.push({ id: match.id, fills });
      return { ...r, status: "update", reason: `Fill in ${Object.keys(fills).map((k) => FIELD_WORDS[k]).join(", ")}` };
    }
    return { ...r, status: "exists", reason: sk ? "Already on the site" : "Same name and city already open" };
  });
  const toAdd = preview.filter((r) => r.status === "new");
  // Open NetSuite jobs on the site that this (full) In Progress list no longer has. Private moves aren't in NetSuite.
  const missing: MissingJob[] = existing
    .filter((e) => (e.stage === "pipeline" || e.stage === "scheduled") && e.job_type !== "private_move" && e.job_type !== "inv_haul" && !matched.has(e.id))
    .map((e) => ({ id: e.id, customerName: e.customer_name, jobType: e.job_type, stage: e.stage, scheduledDate: e.scheduled_date, serial: e.serial, createdAt: e.created_at }));

  if (!b.commit) return c.json({ rows: preview, bad, newCount: toAdd.length, updateCount: updates.length, missing });

  const user = c.get("user");
  const max = await c.env.DB.prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM jobs WHERE stage = 'pipeline'").first<{ m: number }>();
  let order = max?.m ?? 0;
  const stmts: D1PreparedStatement[] = [];
  const newIds: string[] = [];
  for (const r of toAdd) {
    const id = newId();
    newIds.push(id);
    order += 1;
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO jobs (id, customer_name, address, city, phone, email, serial, balance_cents, job_type, office_notes, sort_order, moody, source, created_by, tlo_notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'netsuite', ?, ?)`,
      ).bind(id, r.customerName.slice(0, 160), r.address.slice(0, 500), r.city.slice(0, 80), r.phone.slice(0, 40), r.email.trim().slice(0, 200), r.serial.slice(0, 60), r.balanceCents, r.jobType,
        (r.notStarted && r.jobType !== "shop_build" ? `NetSuite: Not Started (check the job type). ${r.notes}` : r.notes).trim().slice(0, 2000), order, importMoody(r) ? 1 : 0, user.id, r.tlo.slice(0, 3000)),
      c.env.DB.prepare("INSERT INTO job_events (id, job_id, user_id, kind, detail) VALUES (?, ?, ?, 'created', ?)").bind(newId(), id, user.id, `Imported from NetSuite (${JOB_TYPE_LABELS[r.jobType]})`),
    );
    // Shop builds wait on the Shop builds tab until someone marks them at Moody.
    const notStartedShop = r.notStarted && r.jobType === "shop_build";
    if (notStartedShop || holdsForShop(r.jobType, r.customerName.includes("|") ? r.customerName : `${r.customerName} | ${r.lot}`)) stmts.push(c.env.DB.prepare("UPDATE jobs SET shop_hold = 1 WHERE id = ?").bind(id));
  }
  for (const u of updates) {
    const cols = Object.keys(u.fills);
    // Only fill columns that are still blank, in case someone edited the job since the preview.
    const guards = cols.map((k) => (k === "balance_cents" ? "balance_cents IS NULL" : k === "customer_name" ? "instr(customer_name, '|') = 0" : `${k} = ''`)).join(" AND ");
    const extra = cols.includes("address") || cols.includes("city") ? ", geo_status = 'none', lat = NULL, lng = NULL" : "";
    stmts.push(
      c.env.DB.prepare(`UPDATE jobs SET ${cols.map((k) => `${k} = ?`).join(", ")}${extra}, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND ${guards}`)
        .bind(...cols.map((k) => u.fills[k]), u.id),
      c.env.DB.prepare("INSERT INTO job_events (id, job_id, user_id, kind, detail) VALUES (?, ?, ?, 'imported', ?)").bind(newId(), u.id, user.id, `Filled in from NetSuite: ${cols.map((k) => FIELD_WORDS[k]).join(", ")}`),
    );
  }
  // Flag jobs NetSuite no longer lists; clear the flag on ones it lists again.
  for (const m of missing) {
    stmts.push(c.env.DB.prepare("UPDATE jobs SET missing_from_netsuite_at = COALESCE(missing_from_netsuite_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) WHERE id = ?").bind(m.id));
  }
  const nowFound = existing.filter((e) => e.missing_from_netsuite_at && matched.has(e.id));
  for (const e of nowFound) stmts.push(c.env.DB.prepare("UPDATE jobs SET missing_from_netsuite_at = NULL WHERE id = ?").bind(e.id));
  const newlyMissing = missing.filter((m) => !existing.find((e) => e.id === m.id)?.missing_from_netsuite_at);
  for (const m of newlyMissing) {
    stmts.push(c.env.DB.prepare("INSERT INTO job_events (id, job_id, user_id, kind, detail) VALUES (?, ?, ?, 'netsuite', 'Not in NetSuite In Progress list anymore')").bind(newId(), m.id, user.id));
  }
  // Every job this import listed has now been looked up; later imports skip opening it.
  for (const id of [...matched, ...newIds]) stmts.push(c.env.DB.prepare("UPDATE jobs SET import_checked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND import_checked_at IS NULL").bind(id));
  for (let i = 0; i < stmts.length; i += 80) await c.env.DB.batch(stmts.slice(i, i + 80));
  // Tell each new customer we've got their order (repos and INV hauls are skipped inside).
  notifyLater(c.env, ctxOf(c), newIds);
  c.executionCtx.waitUntil(inventoryOnTasks(c.env, newIds).catch((e) => console.error("inventory", e)));
  return c.json({ rows: preview, bad, added: toAdd.length, updated: updates.length, skipped: preview.length - toAdd.length - updates.length, missing, cleared: nowFound.length });
});
