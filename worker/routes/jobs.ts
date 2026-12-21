import { Hono, type Context } from "hono";
import {
  CALL_STATUS_LABELS,
  DRIVER_LOG_DAYS,
  JOB_TYPE_LABELS,
  MAX_PDF_BYTES,
  MAX_PHOTO_BYTES,
  MAX_PHOTOS_PER_JOB,
  isCallStatus,
  isJobType,
  amountToCollect,
  isPaymentMethod,
  isKeptPaidTo,
  holdsForShop,
  atMoodyName,
  missingDriverAnswers,
  NO_EXPENSE,
  permissionsFor,
  type ApprovedExpense,
  type CashCollection,
  type JobEvent,
  type JobType,
} from "../../shared/domain";
import { draftForJob, loadPricing } from "../pricing-store";
import { readJobPhotos } from "../photo-reader";
import { geocodePending, loadLots } from "../geocode";
import { rollOverMissedJobs } from "../rollover";
import { NOTE_SELECT, endOfDay, toNote } from "./notes";
import { newId, requirePermission } from "../auth";
import { addDays, isIsoDate, localToday } from "../dates";
import type { AppEnv, SessionUser } from "../env";
import { lateUntil, toDriverJob, toOfficeJob, type JobRow, type PhotoRow } from "../serialize";
import { notifyLater } from "../notify";
import { inventoryOnExpense, inventoryOnJobDeleted, inventoryOnTasks } from "../inventory";
import { ctxOf } from "./import";

export const jobRoutes = new Hono<AppEnv>();
export const listRoutes = new Hono<AppEnv>();

type C = Context<AppEnv>;

const JOB_SELECT = `SELECT j.*, u.name AS driver_name, u.color AS driver_color, h.name AS helper_name, h.color AS helper_color, m.name AS at_moody_by_name FROM jobs j LEFT JOIN users u ON u.id = j.driver_id LEFT JOIN users h ON h.id = j.helper_driver_id LEFT JOIN users m ON m.id = j.at_moody_by`;

async function photosForJobs(db: D1Database, ids: string[]): Promise<PhotoRow[]> {
  if (!ids.length) return [];
  const out: PhotoRow[] = [];
  // D1 caps bound parameters per statement; chunk to stay well under it.
  for (let i = 0; i < ids.length; i += 50) {
    const chunk = ids.slice(i, i + 50);
    const { results } = await db
      .prepare(`SELECT id, job_id, created_at FROM job_photos WHERE job_id IN (${chunk.map(() => "?").join(",")}) ORDER BY created_at`)
      .bind(...chunk)
      .all<PhotoRow>();
    out.push(...results);
  }
  return out;
}

async function getJob(db: D1Database, id: string): Promise<JobRow | null> {
  return db.prepare(`${JOB_SELECT} WHERE j.id = ?`).bind(id).first<JobRow>();
}

async function logEvent(db: D1Database, jobId: string, userId: string, kind: string, detail = ""): Promise<void> {
  await db.prepare("INSERT INTO job_events (id, job_id, user_id, kind, detail) VALUES (?, ?, ?, ?, ?)")
    .bind(newId(), jobId, userId, kind, detail)
    .run();
}

function driverLogCutoffIso(): string {
  return new Date(Date.now() - DRIVER_LOG_DAYS * 86400_000).toISOString();
}

/** Can this user see this job at all? Office roles see everything; drivers only their own scheduled work, for 60 days after submitting. */
/** A driver whose job rolled back unsubmitted can still open and send it in for 48 hours (until they say they didn't do it). */
function lateFor(user: SessionUser, job: JobRow): boolean {
  if (user.role !== "driver" || (job.missed_driver_id !== user.id && job.missed_helper_id !== user.id)) return false;
  const until = lateUntil(job);
  return !!until && until > new Date().toISOString();
}

function canSee(user: SessionUser, job: JobRow): boolean {
  if (permissionsFor(user.role).viewAllDrivers) return true;
  if (lateFor(user, job)) return true;
  if ((job.driver_id !== user.id && job.helper_driver_id !== user.id) || job.stage === "pipeline") return false;
  if (job.submitted_at && job.submitted_at < driverLogCutoffIso()) return false;
  return true;
}

/** May this user add photos/notes and submit? The assigned driver, or the scheduler on anyone's job. Locked once approved. */
function canWork(user: SessionUser, job: JobRow): boolean {
  if (lateFor(user, job)) return true;
  if (job.stage !== "scheduled" && job.stage !== "submitted") return false;
  if (user.role === "scheduler") return true;
  return user.role === "driver" && (job.driver_id === user.id || job.helper_driver_id === user.id);
}

async function respondJob(c: C, job: JobRow, withEvents = false) {
  const photos = await photosForJobs(c.env.DB, [job.id]);
  const user = c.get("user");
  if (!permissionsFor(user.role).viewFinancial) return c.json(toDriverJob(job, photos));
  const out = toOfficeJob(job, photos);
  if (job.stage === "submitted" && permissionsFor(user.role).viewPendingExpenses) out.draft = draftForJob(job, await loadPricing(c.env.DB));
  if (job.stage === "approved") out.expenses = await expensesFor(c.env.DB, [job.id]);
  if (withEvents) {
    const { results } = await c.env.DB.prepare(
      `SELECT e.id, e.kind, e.detail, e.created_at, COALESCE(u.name, 'System') AS user_name
       FROM job_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.job_id = ? ORDER BY e.created_at DESC LIMIT 100`,
    )
      .bind(job.id)
      .all<{ id: string; kind: string; detail: string; created_at: string; user_name: string }>();
    out.events = results.map((e): JobEvent => ({ id: e.id, kind: e.kind, detail: e.detail, userName: e.user_name, createdAt: e.created_at }));
  }
  return c.json(out);
}

async function expensesFor(db: D1Database, jobIds: string[]): Promise<(ApprovedExpense & { jobId: string })[]> {
  if (!jobIds.length) return [];
  const out: (ApprovedExpense & { jobId: string })[] = [];
  for (let i = 0; i < jobIds.length; i += 50) {
    const chunk = jobIds.slice(i, i + 50);
    const { results } = await db
      .prepare(`SELECT * FROM expenses WHERE job_id IN (${chunk.map(() => "?").join(",")}) ORDER BY kind DESC`)
      .bind(...chunk)
      .all<{ id: string; job_id: string; kind: "main" | "fuel"; description: string; basis: string; amount_cents: number; approved_at: string; entered_at: string | null }>();
    out.push(...results.map((e) => ({
      id: e.id, jobId: e.job_id, kind: e.kind, description: e.description, basis: e.basis, amountCents: e.amount_cents, approvedAt: e.approved_at, enteredAt: e.entered_at,
    })));
  }
  return out;
}

function parseMiles(v: unknown): number | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n < 5000 ? Math.round(n * 10) / 10 : undefined;
}

const str = (v: unknown, max = 500): string | undefined => (typeof v === "string" ? v.trim().slice(0, max) : undefined);

function parseBalance(v: unknown): number | null | undefined {
  if (v === undefined) return undefined;
  if (v === null || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.round(n * 100);
}

// ---------- Office: board (pipeline + calendar) ----------

jobRoutes.get("/shop-builds", requirePermission("viewPipeline"), async (c) => {
  const since = new Date(Date.now() - 14 * 86400_000).toISOString();
  const [waiting, recent] = await Promise.all([
    c.env.DB.prepare(`${JOB_SELECT} WHERE j.stage = 'pipeline' AND j.shop_hold = 1 ORDER BY j.created_at`).all<JobRow>(),
    c.env.DB.prepare(`${JOB_SELECT} WHERE j.shop_hold = 0 AND j.at_moody_at >= ? ORDER BY j.at_moody_at DESC LIMIT 50`).bind(since).all<JobRow>(),
  ]);
  return c.json({ waiting: waiting.results.map((j) => toOfficeJob(j, [])), recent: recent.results.map((j) => toOfficeJob(j, [])) });
});

/**
 * Everything on the calendar (any week), for the board's search box.
 * Pipeline jobs aren't included: the board already has them.
 */
jobRoutes.get("/searchable", requirePermission("viewPipeline"), async (c) => {
  const since = addDays(localToday(c.env.TIMEZONE), -120);
  const { results } = await c.env.DB.prepare(
    // On the calendar only (scheduled, or submitted and waiting for review). Finished jobs are searched on the Completed page.
    `${JOB_SELECT} WHERE j.stage = 'scheduled' OR (j.stage = 'submitted' AND COALESCE(j.scheduled_date, substr(j.created_at, 1, 10)) >= ?)
     ORDER BY j.scheduled_date DESC LIMIT 1500`,
  ).bind(since).all<JobRow>();
  return c.json(results.map((j) => toOfficeJob(j, [])));
});

jobRoutes.get("/board", requirePermission("viewPipeline"), async (c) => {
  await rollOverMissedJobs(c.env);
  const today = localToday(c.env.TIMEZONE);
  const from = isIsoDate(c.req.query("from")) ? c.req.query("from")! : today;
  const to = isIsoDate(c.req.query("to")) ? c.req.query("to")! : addDays(from, 6);
  const [pipeline, scheduled] = await Promise.all([
    c.env.DB.prepare(`${JOB_SELECT} WHERE j.stage = 'pipeline' AND j.shop_hold = 0 ORDER BY j.created_at DESC, j.sort_order DESC`).all<JobRow>(),
    c.env.DB.prepare(
      `${JOB_SELECT} WHERE j.stage != 'pipeline' AND j.scheduled_date BETWEEN ? AND ? ORDER BY j.scheduled_date, j.sort_order, j.created_at`,
    )
      .bind(from, to)
      .all<JobRow>(),
  ]);
  const all = [...pipeline.results, ...scheduled.results];
  // Put any new addresses on the map in the background (free geocoders, cached per job).
  if (all.some((j) => (j as { geo_status?: string }).geo_status === "none")) c.executionCtx.waitUntil(geocodePending(c.env).catch(() => {}));
  const photos = await photosForJobs(c.env.DB, all.map((j) => j.id));
  const { results: notes } = await c.env.DB.prepare(`${NOTE_SELECT} WHERE n.date BETWEEN ? AND ? ORDER BY n.date, n.sort_order, n.created_at`).bind(from, to).all();
  return c.json({
    today,
    from,
    to,
    pipeline: pipeline.results.map((j) => toOfficeJob(j, photos)),
    scheduled: scheduled.results.map((j) => toOfficeJob(j, photos)),
    notes: notes.map((n) => toNote(n as unknown as Parameters<typeof toNote>[0])),
  });
});

jobRoutes.post("/", requirePermission("editSchedule"), async (c) => {
  const user = c.get("user");
  const b = await c.req.json().catch(() => ({}));
  const customerName = str(b.customerName, 120);
  if (!customerName) return c.json({ error: "Enter the customer's name." }, 400);
  if (!isJobType(b.jobType)) return c.json({ error: "Pick a job type." }, 400);
  const balance = parseBalance(b.balance);
  if (b.balance !== undefined && b.balance !== null && b.balance !== "" && balance === undefined) {
    return c.json({ error: "Balance must be a dollar amount." }, 400);
  }
  const serial = str(b.serial, 60) ?? "";
  if (serial) {
    const dupe = await c.env.DB.prepare("SELECT id FROM jobs WHERE serial = ? AND stage IN ('pipeline','scheduled') LIMIT 1")
      .bind(serial)
      .first<{ id: string }>();
    if (dupe && !b.allowDuplicate) return c.json({ error: "A job with this serial number is already open.", duplicateOf: dupe.id }, 409);
  }
  const id = newId();
  const maxOrder = await c.env.DB.prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM jobs WHERE stage = 'pipeline'").first<{ m: number }>();
  await c.env.DB.prepare(
    `INSERT INTO jobs (id, customer_name, address, city, phone, email, serial, building, balance_cents, job_type, office_notes, sort_order, source, created_by, tlo_notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id, customerName, str(b.address) ?? "", str(b.city, 80) ?? "", str(b.phone, 40) ?? "", str(b.email, 200) ?? "", serial, str(b.building, 120) ?? "",
      balance ?? null, b.jobType, str(b.officeNotes, 2000) ?? "", (maxOrder?.m ?? 0) + 1, str(b.source, 30) || "manual", user.id,
      str(b.tloNotes, 3000) ?? "",
    )
    .run();
  const hold = holdsForShop(b.jobType, customerName);
  if (hold) await c.env.DB.prepare("UPDATE jobs SET shop_hold = 1 WHERE id = ?").bind(id).run();
  notifyLater(c.env, ctxOf(c), [id]);
  c.executionCtx.waitUntil(inventoryOnTasks(c.env, [id]).catch((e) => console.error("inventory", e)));
  await logEvent(c.env.DB, id, user.id, "created", hold ? "Added to Shop builds (waiting to get to Moody)" : `Added to pipeline (${JOB_TYPE_LABELS[b.jobType as keyof typeof JOB_TYPE_LABELS]})`);
  return c.json(toOfficeJob((await getJob(c.env.DB, id))!, []), 201);
});

jobRoutes.patch("/:id", requirePermission("editSchedule"), async (c) => {
  const user = c.get("user");
  const job = await getJob(c.env.DB, c.req.param("id"));
  if (!job) return c.json({ error: "Job not found." }, 404);
  const b = await c.req.json().catch(() => ({}));
  const sets: string[] = [];
  const vals: unknown[] = [];
  const events: [string, string][] = [];
  const set = (col: string, v: unknown) => { sets.push(`${col} = ?`); vals.push(v); };

  for (const [key, col, max] of [
    ["customerName", "customer_name", 120], ["address", "address", 500], ["city", "city", 80], ["phone", "phone", 40], ["email", "email", 200],
    ["serial", "serial", 60], ["building", "building", 120], ["officeNotes", "office_notes", 2000], ["scheduledTime", "scheduled_time", 20],
    ["tloNotes", "tlo_notes", 3000],
  ] as const) {
    const v = str(b[key], max);
    if (v !== undefined) {
      if (key === "customerName" && !v) return c.json({ error: "Customer name can't be empty." }, 400);
      set(col, v);
    }
  }
  if ((str(b.address) !== undefined && str(b.address) !== job.address) || (str(b.city, 80) !== undefined && str(b.city, 80) !== job.city)) {
    sets.push("geo_status = 'none'", "lat = NULL", "lng = NULL");
  }
  if (b.balance !== undefined) {
    const bal = parseBalance(b.balance);
    if (bal === undefined) return c.json({ error: "Balance must be a dollar amount." }, 400);
    set("balance_cents", bal);
  }
  if (b.jobType !== undefined) {
    const jt: unknown = b.jobType;
    if (!isJobType(jt)) return c.json({ error: "Pick a job type." }, 400);
    if (jt !== job.job_type && job.stage === "approved") return c.json({ error: "This job is approved. Use \"Edit expense\" to reopen it first." }, 400);
    if (jt !== job.job_type) { set("job_type", jt); events.push(["job_type", `Job type → ${JOB_TYPE_LABELS[jt]}`]); }
  }
  if (b.callStatus !== undefined) {
    const cs: unknown = b.callStatus;
    if (!isCallStatus(cs)) return c.json({ error: "Unknown call status." }, 400);
    set("call_status", cs);
    if (cs === "attempted") {
      sets.push("call_attempts = call_attempts + 1");
      events.push(["call", `Call attempt #${job.call_attempts + 1}${b.callNote ? `: ${str(b.callNote, 300)}` : ""}`]);
    } else if (cs !== job.call_status) {
      events.push(["call", `${CALL_STATUS_LABELS[cs]}${b.callNote ? `: ${str(b.callNote, 300)}` : ""}`]);
    }
  }
  if (b.sortOrder !== undefined && Number.isInteger(b.sortOrder)) set("sort_order", b.sortOrder);

  // Expense review fields: scheduler only, and frozen once approved.
  const reviewKeys = ["moody", "miles", "lotTakenTo", "reportedCustomerName", "amountOverride", "collected", "collectedMethod", "escort", "keptPaidInFull", "keptPaidTo"];
  if (reviewKeys.some((k) => b[k] !== undefined)) {
    if (!permissionsFor(user.role).approveExpenses) return c.json({ error: "Only the scheduler can change expense details." }, 403);
    if (job.stage === "approved") return c.json({ error: "This job is approved; its expense is locked." }, 400);
    if (typeof b.moody === "boolean") { set("moody", b.moody ? 1 : 0); events.push(["review", b.moody ? "Marked Moody (10%)" : "Unmarked Moody"]); }
    const miles = parseMiles(b.miles);
    if (b.miles !== undefined) { if (miles === undefined) return c.json({ error: "Miles must be a number." }, 400); set("miles", miles); }
    const lot = str(b.lotTakenTo, 120); if (lot !== undefined) set("lot_taken_to", lot);
    const rn = str(b.reportedCustomerName, 120); if (rn !== undefined) set("reported_customer_name", rn);
    if (b.collected !== undefined) {
      const amt = parseBalance(b.collected);
      if (amt === undefined) return c.json({ error: "Amount collected must be dollars." }, 400);
      set("collected_cents", amt);
    }
    if (b.collectedMethod !== undefined) {
      if (b.collectedMethod !== null && !isPaymentMethod(b.collectedMethod)) return c.json({ error: "Pick cash, check or card." }, 400);
      set("collected_method", b.collectedMethod);
    }
    if (b.escort !== undefined) {
      const amt = parseBalance(b.escort);
      if (amt === undefined) return c.json({ error: "Escort fees must be dollars." }, 400);
      set("escort_cents", amt);
    }
    if (typeof b.keptPaidInFull === "boolean") set("kept_paid_in_full", b.keptPaidInFull ? 1 : 0);
    if (b.keptPaidTo !== undefined) {
      if (b.keptPaidTo !== null && !isKeptPaidTo(b.keptPaidTo)) return c.json({ error: "Pick cash to driver or paid to BHR." }, 400);
      set("kept_paid_to", b.keptPaidTo);
    }
    if (b.amountOverride !== undefined) {
      const amt = parseBalance(b.amountOverride);
      if (amt === undefined) return c.json({ error: "Amount must be dollars." }, 400);
      set("amount_override_cents", amt);
      events.push(["review", amt === null ? "Cleared custom amount" : `Set expense amount to $${(amt / 100).toFixed(2)}`]);
    }
  }

  let driverId = job.driver_id;
  if (b.driverId !== undefined) {
    if (b.driverId === null || b.driverId === "") driverId = null;
    else {
      const d = await c.env.DB.prepare("SELECT id, name FROM users WHERE id = ? AND active = 1").bind(b.driverId).first<{ id: string; name: string }>();
      if (!d) return c.json({ error: "That driver doesn't exist." }, 400);
      driverId = d.id;
      if (d.id !== job.driver_id) events.push(["assign", `Assigned to ${d.name}`]);
    }
    set("driver_id", driverId);
  }

  if (b.scheduledDate !== undefined) {
    if (job.stage === "submitted" || job.stage === "approved") return c.json({ error: "This job is already done; it can't be moved." }, 400);
    if (b.scheduledDate === null) {
      set("scheduled_date", null);
      set("stage", "pipeline");
      // Pipeline jobs have no driver or time; they're picked again when the job goes back on the calendar.
      if (!sets.some((x) => x.startsWith("driver_id"))) set("driver_id", null);
      else { const i = sets.findIndex((x) => x.startsWith("driver_id")); vals[i] = null; }
      set("scheduled_time", null);
      set("helper_driver_id", null);
      driverId = null;
      events.push(["unscheduled", job.driver_name ? `Moved back to pipeline (unassigned from ${job.driver_name})` : "Moved back to pipeline"]);
    } else {
      if (!isIsoDate(b.scheduledDate)) return c.json({ error: "Bad date." }, 400);
      set("scheduled_date", b.scheduledDate);
      set("stage", "scheduled");
      // Default order within a day is the order jobs were placed: new arrivals go last.
      if (b.sortOrder === undefined && b.scheduledDate !== job.scheduled_date) {
        set("sort_order", await endOfDay(c.env.DB, b.scheduledDate, job.id));
      }
      if (b.scheduledDate !== job.scheduled_date) events.push(["scheduled", `Scheduled for ${b.scheduledDate}`]);
    }
  }
  const finalStage = b.scheduledDate === null ? "pipeline" : b.scheduledDate !== undefined ? "scheduled" : job.stage;
  // Second driver on a team haul.
  if (b.helperDriverId !== undefined && b.scheduledDate !== null) {
    if (b.helperDriverId === null || b.helperDriverId === "") {
      set("helper_driver_id", null);
      if (job.helper_driver_id) events.push(["assign", `Removed second driver ${job.helper_name ?? ""}`.trim()]);
    } else {
      if (finalStage !== "scheduled") return c.json({ error: "Put the job on the calendar first." }, 400);
      const h = await c.env.DB.prepare("SELECT id, name FROM users WHERE id = ? AND active = 1 AND role = 'driver'").bind(b.helperDriverId).first<{ id: string; name: string }>();
      if (!h) return c.json({ error: "Pick a driver." }, 400);
      if (h.id === driverId) return c.json({ error: "That's already the main driver." }, 400);
      set("helper_driver_id", h.id);
      if (h.id !== job.helper_driver_id) events.push(["assign", `Added ${h.name} as second driver`]);
    }
  }
  // Changing the main driver to the current second driver: drop the second driver.
  if (b.driverId && b.driverId === job.helper_driver_id && b.helperDriverId === undefined) set("helper_driver_id", null);
  if (finalStage === "scheduled" && !driverId) return c.json({ error: "Pick a driver for this day." }, 400);
  if (finalStage === "pipeline" && b.driverId) return c.json({ error: "Pick a day too. Jobs in the pipeline don't have a driver." }, 400);
  // Putting a pipeline job on the calendar needs a driver chosen in the same step.
  if (job.stage === "pipeline" && finalStage === "scheduled" && !b.driverId) return c.json({ error: "Pick a driver for this day." }, 400);

  if (!sets.length) return c.json({ error: "Nothing to change." }, 400);
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')");
  await c.env.DB.prepare(`UPDATE jobs SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, job.id).run();
  for (const [kind, detail] of events) await logEvent(c.env.DB, job.id, user.id, kind, detail);
  c.executionCtx.waitUntil(inventoryOnTasks(c.env, [job.id]).catch((e) => console.error("inventory", e)));
  return respondJob(c, (await getJob(c.env.DB, job.id))!, true);
});

jobRoutes.delete("/:id", requirePermission("editSchedule"), async (c) => {
  const job = await getJob(c.env.DB, c.req.param("id"));
  if (!job) return c.json({ error: "Job not found." }, 404);
  if (job.stage === "approved") return c.json({ error: "Approved jobs can't be deleted." }, 400);
  if (job.stage === "submitted" && !permissionsFor(c.get("user").role).approveExpenses) return c.json({ error: "Only the scheduler can delete pending jobs." }, 403);
  const { results } = await c.env.DB.prepare("SELECT r2_key FROM job_photos WHERE job_id = ?").bind(job.id).all<{ r2_key: string }>();
  const keys = results.map((r) => r.r2_key);
  if (job.pdf_key) keys.push(job.pdf_key);
  if (keys.length) await c.env.FILES.delete(keys);
  // Before the delete: the inventory link to this job is cleared when the job goes.
  await inventoryOnJobDeleted(c.env, job.id).catch((e) => console.error("inventory", e));
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM job_photos WHERE job_id = ?").bind(job.id),
    c.env.DB.prepare("DELETE FROM job_events WHERE job_id = ?").bind(job.id),
    c.env.DB.prepare("DELETE FROM jobs WHERE id = ?").bind(job.id),
  ]);
  return c.json({ ok: true });
});

// ---------- Customer PDF ----------

jobRoutes.put("/:id/pdf", requirePermission("editSchedule"), async (c) => {
  const job = await getJob(c.env.DB, c.req.param("id"));
  if (!job) return c.json({ error: "Job not found." }, 404);
  const form = await c.req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return c.json({ error: "Choose a PDF file." }, 400);
  if (file.type !== "application/pdf") return c.json({ error: "Only PDF files." }, 400);
  if (file.size > MAX_PDF_BYTES) return c.json({ error: "PDF is too large (20 MB max)." }, 400);
  const key = `pdfs/${job.id}/${newId()}.pdf`;
  await c.env.FILES.put(key, file.stream(), { httpMetadata: { contentType: "application/pdf" } });
  if (job.pdf_key) await c.env.FILES.delete(job.pdf_key);
  await c.env.DB.prepare("UPDATE jobs SET pdf_key = ? WHERE id = ?").bind(key, job.id).run();
  await logEvent(c.env.DB, job.id, c.get("user").id, "pdf", "Customer PDF uploaded");
  return respondJob(c, (await getJob(c.env.DB, job.id))!, true);
});

jobRoutes.get("/:id/pdf", async (c) => {
  const job = await getJob(c.env.DB, c.req.param("id"));
  if (!job || !canSee(c.get("user"), job) || !job.pdf_key) return c.json({ error: "Not found." }, 404);
  const obj = await c.env.FILES.get(job.pdf_key);
  if (!obj) return c.json({ error: "Not found." }, 404);
  return new Response(obj.body, {
    headers: { "content-type": "application/pdf", "cache-control": "private, max-age=300", "content-disposition": "inline" },
  });
});

// ---------- One job (any role, filtered) ----------

jobRoutes.get("/:id", async (c) => {
  const job = await getJob(c.env.DB, c.req.param("id"));
  if (!job || !canSee(c.get("user"), job)) return c.json({ error: "Job not found." }, 404);
  return respondJob(c, job, true);
});


// ---------- Shop builds: wait off the pipeline until they're at Moody ----------

jobRoutes.post("/:id/at-moody", requirePermission("editSchedule"), async (c) => {
  const user = c.get("user");
  const job = await getJob(c.env.DB, c.req.param("id"));
  if (!job) return c.json({ error: "Job not found." }, 404);
  if (job.stage !== "pipeline" || !job.shop_hold) return c.json({ error: "This one is already on the pipeline." }, 400);
  const name = atMoodyName(job.customer_name);
  await c.env.DB.prepare(
    `UPDATE jobs SET shop_hold = 0, at_moody_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), at_moody_by = ?, at_moody_from = customer_name, customer_name = ?,
     updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND shop_hold = 1`,
  ).bind(user.id, name, job.id).run();
  await logEvent(c.env.DB, job.id, user.id, "at_moody", `Marked at Moody by ${user.name}: renamed to "${name}" and sent to the pipeline`);
  return c.json(toOfficeJob((await getJob(c.env.DB, job.id))!, []));
});

jobRoutes.post("/:id/undo-moody", requirePermission("editSchedule"), async (c) => {
  const user = c.get("user");
  const job = await getJob(c.env.DB, c.req.param("id"));
  if (!job) return c.json({ error: "Job not found." }, 404);
  if (job.stage !== "pipeline" || job.shop_hold || !job.at_moody_at) return c.json({ error: "It's already been scheduled, so it can't go back to Shop builds." }, 400);
  await c.env.DB.prepare(
    `UPDATE jobs SET shop_hold = 1, customer_name = COALESCE(at_moody_from, customer_name), at_moody_at = NULL, at_moody_by = NULL, at_moody_from = NULL,
     updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
  ).bind(job.id).run();
  await logEvent(c.env.DB, job.id, user.id, "at_moody", "Undo: not at Moody yet, back on Shop builds");
  return c.json({ ok: true });
});


// ---------- Balances: driver banner, cash confirmations ----------

/** Cash tracking starts with this feature: older jobs never get a banner. */
const COLLECT_START = "2026-12-09";

/** Cash this driver collected (picked "Cash" on the job) and hasn't handed in yet. Stays until they tick it, however many days. */
listRoutes.get("/my/collections", async (c) => {
  const user = c.get("user");
  const { results } = await c.env.DB.prepare(
    `SELECT j.id, j.customer_name, j.scheduled_date, COALESCE(j.collected_cents, j.balance_cents) AS collected_cents FROM jobs j
     WHERE (j.driver_id = ?1 OR j.helper_driver_id = ?1) AND j.collected_method = 'cash' AND COALESCE(j.collected_cents, j.balance_cents) > 0 AND j.collect_ack IS NULL
       AND j.stage IN ('scheduled','submitted','approved') AND j.scheduled_date >= ?2
     ORDER BY j.scheduled_date, j.sort_order`,
  ).bind(user.id, COLLECT_START).all<{ id: string; customer_name: string; scheduled_date: string | null; collected_cents: number }>();
  return c.json(results.map((r) => ({ jobId: r.id, customerName: r.customer_name, date: r.scheduled_date, collectCents: r.collected_cents })));
});

/** Driver: "I gave the cash to the office". Then the scheduler / Jeff confirm they got it. */
jobRoutes.post("/:id/collected", requirePermission("submitJobs"), async (c) => {
  const user = c.get("user");
  const job = await getJob(c.env.DB, c.req.param("id"));
  if (!job || !canSee(user, job)) return c.json({ error: "Job not found." }, 404);
  const cash = job.collected_cents ?? job.balance_cents ?? 0;
  if (job.collected_method !== "cash" || !(cash > 0)) return c.json({ error: "This job isn't marked as paid in cash." }, 400);
  if (job.collect_ack) return c.json({ ok: true });
  await c.env.DB.prepare("UPDATE jobs SET collect_ack = 'cash', collect_ack_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), collect_ack_by = ? WHERE id = ? AND collect_ack IS NULL")
    .bind(user.id, job.id).run();
  await logEvent(c.env.DB, job.id, user.id, "collected", `${user.name} gave the office $${(cash / 100).toFixed(2)} cash: waiting for confirmation`);
  return c.json({ ok: true });
});

const CASH_SELECT = `SELECT j.id, j.customer_name, j.scheduled_date, j.balance_cents, j.collected_cents, j.collect_ack_at, j.collect_confirmed_at,
    u.name AS driver_name, u.color AS driver_color, k.name AS confirmed_by_name
  FROM jobs j LEFT JOIN users u ON u.id = j.collect_ack_by LEFT JOIN users k ON k.id = j.collect_confirmed_by`;
type CashRow = { id: string; customer_name: string; scheduled_date: string | null; balance_cents: number; collected_cents: number | null; collect_ack_at: string | null; collect_confirmed_at: string | null; driver_name: string | null; driver_color: string | null; confirmed_by_name: string | null };
const toCash = (r: CashRow): CashCollection => ({
  jobId: r.id, customerName: r.customer_name, date: r.scheduled_date, driverName: r.driver_name, driverColor: r.driver_color,
  balanceCents: r.balance_cents, collectedCents: r.collected_cents, ackAt: r.collect_ack_at, confirmedAt: r.collect_confirmed_at, confirmedByName: r.confirmed_by_name,
});

/** Cash the drivers say they collected, waiting for the office to confirm. */
listRoutes.get("/cash/pending", requirePermission("viewFinancial"), async (c) => {
  const { results } = await c.env.DB.prepare(`${CASH_SELECT} WHERE j.collect_ack = 'cash' AND j.collect_confirmed_at IS NULL ORDER BY j.collect_ack_at`).all<CashRow>();
  return c.json(results.map(toCash));
});

/** Every cash collection (the record under Accounting): still with the driver, handed in, confirmed. Newest first. */
listRoutes.get("/cash/all", requirePermission("viewFinancial"), async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT j.id, j.customer_name, j.scheduled_date, j.balance_cents, j.collected_cents, j.collect_ack_at, j.collect_confirmed_at,
       COALESCE(u.name, d.name) AS driver_name, COALESCE(u.color, d.color) AS driver_color, k.name AS confirmed_by_name
     FROM jobs j LEFT JOIN users u ON u.id = j.collect_ack_by LEFT JOIN users d ON d.id = j.driver_id LEFT JOIN users k ON k.id = j.collect_confirmed_by
     WHERE j.collect_ack = 'cash' OR (j.collected_method = 'cash' AND COALESCE(j.collected_cents, j.balance_cents) > 0 AND j.scheduled_date >= ? AND j.stage != 'pipeline')
     ORDER BY COALESCE(j.collect_ack_at, j.scheduled_date) DESC LIMIT 300`,
  ).bind(COLLECT_START).all<CashRow>();
  return c.json(results.map(toCash));
});

jobRoutes.post("/:id/cash-confirm", requirePermission("viewFinancial"), async (c) => {
  const user = c.get("user");
  if (!user.confirms_collections) return c.json({ error: "Only the people set to confirm cash (Team page) can do this." }, 403);
  const job = await getJob(c.env.DB, c.req.param("id"));
  if (!job || job.collect_ack !== "cash") return c.json({ error: "Not found." }, 404);
  const undo = (await c.req.json().catch(() => ({}))).undo === true;
  await c.env.DB.prepare(undo
    ? "UPDATE jobs SET collect_confirmed_at = NULL, collect_confirmed_by = NULL WHERE id = ?"
    : "UPDATE jobs SET collect_confirmed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), collect_confirmed_by = ? WHERE id = ? AND collect_confirmed_at IS NULL",
  ).bind(...(undo ? [job.id] : [user.id, job.id])).run();
  await logEvent(c.env.DB, job.id, user.id, "collected", undo ? `${user.name} un-confirmed the cash` : `${user.name} confirmed the cash came in`);
  return c.json({ ok: true });
});

// ---------- Driver work: job type, notes, photos, submit ----------

/**
 * A driver adds an INV Haul they did that wasn't on their schedule, so it can be expensed like any other.
 * It goes on their own calendar for that day; they then add photos and miles and submit as usual.
 */
jobRoutes.post("/driver-inv", requirePermission("submitJobs"), async (c) => driverAdd(c, "inv_haul"));
jobRoutes.post("/driver-add", requirePermission("submitJobs"), async (c) => driverAdd(c, null));

/**
 * A driver adds a job they did that wasn't on their schedule (any type), so it can be expensed like any other.
 * If the office already has it waiting in the pipeline (same serial, or same customer name), that job moves onto the
 * driver's day instead of a second copy being made. It goes on their calendar for that day; they add photos and submit.
 */
async function driverAdd(c: C, forced: JobType | null) {
  const user = c.get("user");
  if (user.role !== "driver") return c.json({ error: "Only drivers add their own jobs here." }, 403);
  const b = await c.req.json().catch(() => ({}));
  const jobType: JobType | null = forced ?? (isJobType(b.jobType) ? b.jobType : null);
  if (!jobType) return c.json({ error: "Pick what kind of job it was." }, 400);
  const serial = (str(b.serial, 60) ?? "").toUpperCase().trim();
  const inv = jobType === "inv_haul";
  const from = str(b.fromLot, 80) ?? "";
  const to = str(b.toLot, 80) ?? "";
  const customer = (str(b.customerName, 160) ?? "").trim();
  if (inv && !serial) return c.json({ error: "Enter the serial number." }, 400);
  if (inv && (!from || !to)) return c.json({ error: "Enter the lot you picked it up from and the lot you took it to." }, 400);
  if (!inv && !customer) return c.json({ error: "Enter the customer's name." }, 400);
  const today = localToday(c.env.TIMEZONE);
  const date = isIsoDate(b.date) ? b.date : today;
  if (date > today) return c.json({ error: "Add jobs on the day you do them (or after)." }, 400);
  if (date < addDays(today, -30)) return c.json({ error: "That's more than 30 days ago. Ask the office to add it." }, 400);
  const notes = str(b.notes, 2000) ?? "";
  const key = serial.replace(/[^A-Z0-9]/g, "");
  const nameKey = (n: string) => n.split("|")[0]!.toLowerCase().replace(/[^a-z]/g, "");

  // Already on the site? Same serial first, then (not INV) the same customer name in the pipeline.
  const { results: open } = await c.env.DB.prepare(
    `SELECT j.id, j.customer_name, j.serial, j.driver_id, j.helper_driver_id, j.scheduled_date, j.stage, u.name AS driver
     FROM jobs j LEFT JOIN users u ON u.id = j.driver_id WHERE j.stage IN ('pipeline','scheduled')`,
  ).all<{ id: string; customer_name: string; serial: string; driver_id: string | null; helper_driver_id: string | null; scheduled_date: string | null; stage: string; driver: string | null }>();
  const hit = (key && open.find((o) => o.serial.toUpperCase().replace(/[^A-Z0-9]/g, "") === key))
    || (!inv && customer && open.find((o) => o.stage === "pipeline" && nameKey(o.customer_name) === nameKey(customer)))
    || null;
  if (hit && !b.allowDuplicate) {
    if (hit.stage === "scheduled" && (hit.driver_id === user.id || hit.helper_driver_id === user.id)) {
      return c.json({ error: "That job is already on your schedule.", existingId: hit.id }, 409);
    }
    if (hit.stage === "pipeline") {
      // The office has it waiting: put it on this driver's day.
      const maxO = await c.env.DB.prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM jobs WHERE stage = 'scheduled' AND scheduled_date = ? AND driver_id = ?").bind(date, user.id).first<{ m: number }>();
      await c.env.DB.prepare(
        `UPDATE jobs SET stage = 'scheduled', driver_id = ?, helper_driver_id = NULL, scheduled_date = ?, sort_order = ?, job_type = ?,
           driver_notes = CASE WHEN ? = '' THEN driver_notes ELSE TRIM(driver_notes || char(10) || ?) END, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ? AND stage = 'pipeline'`,
      ).bind(user.id, date, (maxO?.m ?? 0) + 1, jobType, notes, notes, hit.id).run();
      await logEvent(c.env.DB, hit.id, user.id, "schedule", `${user.name} did this job off the schedule on ${date}: moved from the pipeline to their day`);
      return respondJob(c, (await getJob(c.env.DB, hit.id))!);
    }
    const where = `on the calendar${hit.driver ? ` for ${hit.driver}` : ""}${hit.scheduled_date ? ` on ${hit.scheduled_date}` : ""}`;
    return c.json({ error: `${serial && key ? "A job with that serial" : "A job for that customer"} is already ${where}. Add it anyway only if this is a different job.`, duplicate: true }, 409);
  }
  const id = newId();
  const name = inv ? `${from} → ${to}` : customer; // the map finds an INV haul's lot from lot_taken_to
  const maxOrder = await c.env.DB.prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM jobs WHERE stage = 'scheduled' AND scheduled_date = ? AND driver_id = ?")
    .bind(date, user.id).first<{ m: number }>();
  await c.env.DB.prepare(
    `INSERT INTO jobs (id, customer_name, serial, building, city, job_type, stage, driver_id, scheduled_date, call_status, sort_order, source, created_by, lot_taken_to, driver_notes)
     VALUES (?, ?, ?, ?, ?, ?, 'scheduled', ?, ?, 'confirmed', ?, 'driver', ?, ?, ?)`,
  )
    .bind(id, name, serial, str(b.building, 120) ?? "", str(b.city, 80) ?? "", jobType, user.id, date, (maxOrder?.m ?? 0) + 1, user.id, inv ? to : "", notes)
    .run();
  await logEvent(c.env.DB, id, user.id, "created", `${user.name} added this ${JOB_TYPE_LABELS[jobType]} (${name}); it wasn't on the schedule`);
  c.executionCtx.waitUntil(geocodePending(c.env, 3).catch(() => {}));
  return respondJob(c, (await getJob(c.env.DB, id))!);
}

jobRoutes.patch("/:id/work", requirePermission("submitJobs"), async (c) => {
  const user = c.get("user");
  const job = await getJob(c.env.DB, c.req.param("id"));
  if (!job || !canSee(user, job)) return c.json({ error: "Job not found." }, 404);
  if (!canWork(user, job)) return c.json({ error: "This job is locked." }, 400);
  const b = await c.req.json().catch(() => ({}));
  const sets: string[] = [];
  const vals: unknown[] = [];
  if (b.jobType !== undefined) {
    const jt: unknown = b.jobType;
    if (!isJobType(jt)) return c.json({ error: "Pick a job type." }, 400);
    sets.push("job_type = ?"); vals.push(jt);
    if (jt !== job.job_type) await logEvent(c.env.DB, job.id, user.id, "job_type", `Driver set job type → ${JOB_TYPE_LABELS[jt]}`);
    // Remember what the job was, so a delivery attempt can go back to the pipeline as that type.
    if (jt === "delivery_attempt" && job.job_type !== "delivery_attempt" && !job.planned_job_type) { sets.push("planned_job_type = ?"); vals.push(job.job_type); }
  }
  const reason = str(b.attemptReason, 500);
  if (reason !== undefined) { sets.push("attempt_reason = ?"); vals.push(reason); }
  const notes = str(b.driverNotes, 4000);
  if (notes !== undefined) { sets.push("driver_notes = ?"); vals.push(notes); }
  const rn = str(b.reportedCustomerName, 120);
  if (rn !== undefined) { sets.push("reported_customer_name = ?"); vals.push(rn); }
  const miles = parseMiles(b.miles);
  if (b.miles !== undefined) {
    if (miles === undefined) return c.json({ error: "Miles must be a number." }, 400);
    sets.push("miles = ?"); vals.push(miles);
  }
  const lot = str(b.lotTakenTo, 120);
  if (lot !== undefined) { sets.push("lot_taken_to = ?"); vals.push(lot); }
  if (b.collected !== undefined) {
    const amt = parseBalance(b.collected);
    if (amt === undefined) return c.json({ error: "Amount collected must be dollars." }, 400);
    sets.push("collected_cents = ?"); vals.push(amt);
  }
  if (b.collectedMethod !== undefined) {
    if (b.collectedMethod !== null && !isPaymentMethod(b.collectedMethod)) return c.json({ error: "Pick cash, check or card." }, 400);
    sets.push("collected_method = ?"); vals.push(b.collectedMethod);
  }
  const ref = str(b.collectedRef, 80);
  if (ref !== undefined) { sets.push("collected_ref = ?"); vals.push(ref); }
  if (b.keptPaidInFull !== undefined) {
    if (b.keptPaidInFull !== null && typeof b.keptPaidInFull !== "boolean") return c.json({ error: "Answer yes or no." }, 400);
    sets.push("kept_paid_in_full = ?"); vals.push(b.keptPaidInFull === null ? null : b.keptPaidInFull ? 1 : 0);
    if (b.keptPaidInFull !== true) sets.push("kept_paid_to = NULL");
  }
  if (b.keptPaidTo !== undefined) {
    if (b.keptPaidTo !== null && !isKeptPaidTo(b.keptPaidTo)) return c.json({ error: "Pick cash to driver or paid to BHR." }, 400);
    sets.push("kept_paid_to = ?"); vals.push(b.keptPaidTo);
  }
  if (!sets.length) return c.json({ error: "Nothing to change." }, 400);
  sets.push("updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')");
  await c.env.DB.prepare(`UPDATE jobs SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, job.id).run();
  return respondJob(c, (await getJob(c.env.DB, job.id))!);
});

jobRoutes.post("/:id/photos", requirePermission("submitJobs"), async (c) => {
  const user = c.get("user");
  const job = await getJob(c.env.DB, c.req.param("id"));
  if (!job || !canSee(user, job)) return c.json({ error: "Job not found." }, 404);
  if (!canWork(user, job)) return c.json({ error: "This job is locked." }, 400);
  const form = await c.req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return c.json({ error: "Choose a photo." }, 400);
  if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(file.type)) return c.json({ error: "Photos must be JPG, PNG, WebP or HEIC." }, 400);
  if (file.size > MAX_PHOTO_BYTES) return c.json({ error: "Photo is too large (10 MB max)." }, 400);
  const id = newId();
  const key = `photos/${job.id}/${id}`;
  // Reserve the slot first so two uploads at once can't make a fifth photo.
  const res = await c.env.DB.prepare(
    `INSERT INTO job_photos (id, job_id, r2_key, content_type, size_bytes, uploaded_by)
     SELECT ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM job_photos WHERE job_id = ?) < ?`,
  )
    .bind(id, job.id, key, file.type, file.size, user.id, job.id, MAX_PHOTOS_PER_JOB)
    .run();
  if (!res.meta.changes) return c.json({ error: `A job can have ${MAX_PHOTOS_PER_JOB} photos at most. Delete one first.` }, 400);
  try {
    await c.env.FILES.put(key, file.stream(), { httpMetadata: { contentType: file.type } });
  } catch (e) {
    await c.env.DB.prepare("DELETE FROM job_photos WHERE id = ?").bind(id).run();
    throw e;
  }
  return respondJob(c, (await getJob(c.env.DB, job.id))!);
});

/** A building that's been expensed is off our plate: its open scheduling notes are done. */
const closeNotes = (db: D1Database, jobId: string, userId: string) =>
  db.prepare("UPDATE scheduling_notes SET done_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), done_by = ? WHERE job_id = ? AND done_at IS NULL").bind(userId, jobId).run();

jobRoutes.post("/:id/submit", requirePermission("submitJobs"), async (c) => {
  const user = c.get("user");
  const job = await getJob(c.env.DB, c.req.param("id"));
  if (!job || !canSee(user, job)) return c.json({ error: "Job not found." }, 404);
  const late = lateFor(user, job);
  if ((job.stage !== "scheduled" && !late) || !canWork(user, job)) return c.json({ error: job.stage === "pipeline" ? "The 48 hours to send this in are up. Call the office." : "This job was already submitted." }, 400);
  const missing = missingDriverAnswers({
    jobType: job.job_type as JobType, reportedCustomerName: job.reported_customer_name, miles: job.miles, lotTakenTo: job.lot_taken_to,
    collectCents: amountToCollect(job.job_type as JobType, job.balance_cents), collectedCents: job.collected_cents, collectedMethod: job.collected_method,
    keptPaidInFull: job.kept_paid_in_full === null ? null : !!job.kept_paid_in_full,
    keptPaidTo: isKeptPaidTo(job.kept_paid_to) ? job.kept_paid_to : null,
    attemptReason: job.attempt_reason ?? "",
  });
  if (missing.length) return c.json({ error: `Fill in: ${missing.join(", ")}.`, missing }, 400);
  if (late) {
    // Sent in late: back on the driver(s) and the day it was done, then submitted as usual.
    await c.env.DB.prepare(
      `UPDATE jobs SET stage = 'submitted', driver_id = COALESCE(missed_driver_id, ?), helper_driver_id = missed_helper_id, scheduled_date = missed_date,
         missed_seen_at = COALESCE(missed_seen_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
         submitted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND stage = 'pipeline'`,
    ).bind(user.id, job.id).run();
    await logEvent(c.env.DB, job.id, user.id, "schedule", `Sent in late by ${user.name} (it was missed on ${job.missed_date})`);
  } else await c.env.DB.prepare(
    "UPDATE jobs SET stage = 'submitted', sent_back_at = NULL, submitted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND stage = 'scheduled'",
  )
    .bind(job.id)
    .run();
  await logEvent(c.env.DB, job.id, user.id, "submitted", `Submitted as ${JOB_TYPE_LABELS[job.job_type as keyof typeof JOB_TYPE_LABELS]}`);
  // A delivery attempt still needs delivering: its notes move to the new copy when it's approved.
  if (job.job_type !== "delivery_attempt") await closeNotes(c.env.DB, job.id, user.id);
  // Lot inventory: an INV haul onto Brett's lots adds the building (with these photos); a job with an inventory serial takes it off.
  c.executionCtx.waitUntil(inventoryOnExpense(c.env, job).catch((e) => console.error("inventory", e)));
  // Read the photos in the background; the driver doesn't wait for it.
  await c.env.DB.prepare("UPDATE jobs SET ai_status = 'reading' WHERE id = ?").bind(job.id).run();
  c.executionCtx.waitUntil(readJobPhotos(c.env, job.id, user.id));
  return respondJob(c, (await getJob(c.env.DB, job.id))!);
});

// ---------- Scheduler review (pending) ----------

jobRoutes.post("/:id/approve", requirePermission("approveExpenses"), async (c) => {
  const job = await getJob(c.env.DB, c.req.param("id"));
  if (!job) return c.json({ error: "Job not found." }, 404);
  if (job.stage !== "submitted") return c.json({ error: "Only submitted jobs can be approved." }, 400);
  const b = await c.req.json().catch(() => ({}));
  const draft = draftForJob(job, await loadPricing(c.env.DB));
  const recordOnly = NO_EXPENSE.has(job.job_type as JobType);
  if (!draft.lines.length && !recordOnly) return c.json({ error: "There's no amount to approve yet. Fix the problems or type an amount.", problems: draft.problems }, 400);
  if (draft.problems.length && !b.force) return c.json({ error: "Check these first, or approve anyway.", problems: draft.problems }, 409);
  const userId = c.get("user").id;
  const res = await c.env.DB.prepare("UPDATE jobs SET stage = 'approved', approved_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND stage = 'submitted'").bind(job.id).run();
  if (!res.meta.changes) return c.json({ error: "Already approved." }, 409);
  if (draft.lines.length) await c.env.DB.batch(
    draft.lines.map((l) =>
      c.env.DB.prepare("INSERT INTO expenses (id, job_id, kind, description, basis, amount_cents, approved_by) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(newId(), job.id, l.kind, l.description, l.basis, l.amountCents, userId),
    ),
  );
  const total = draft.lines.reduce((t, l) => t + l.amountCents, 0);
  // Delivery attempt: the building still needs delivering. Put a fresh copy back in the pipeline as its original type,
  // keeping the original added date (days on us keeps counting) and noting why the last attempt failed.
  const already = job.job_type === "delivery_attempt"
    ? await c.env.DB.prepare("SELECT id FROM jobs WHERE reattempt_of = ? LIMIT 1").bind(job.id).first()
    : null;
  if (job.job_type === "delivery_attempt" && !already) {
    const newId_ = newId();
    const type = job.planned_job_type && job.planned_job_type !== "delivery_attempt" ? job.planned_job_type : "new";
    const reasonText = (job.attempt_reason || "no reason given").trim();
    const note = `Previous delivery attempt (${job.scheduled_date ?? "earlier"}): ${reasonText}`;
    await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO jobs (id, customer_name, address, city, phone, serial, building, balance_cents, job_type, stage, office_notes, sort_order,
           source, created_by, tlo_notes, moody, lat, lng, geo_status, geo_approx, created_at, reattempt_of)
         SELECT ?, customer_name, address, city, phone, serial, building, balance_cents, ?, 'pipeline', ?,
           (SELECT COALESCE(MAX(sort_order), 0) + 10 FROM jobs WHERE stage = 'pipeline'),
           source, ?, tlo_notes, moody, lat, lng, geo_status, geo_approx, created_at, id
         FROM jobs WHERE id = ?`,
      ).bind(newId_, type, `${note}\n${job.office_notes}`.trim(), userId, job.id),
      c.env.DB.prepare("INSERT INTO scheduling_notes (id, job_id, customer_name, text, created_by) VALUES (?, ?, ?, ?, ?)")
        .bind(newId(), newId_, job.customer_name, note, userId),
      c.env.DB.prepare("INSERT INTO job_events (id, job_id, user_id, kind, detail) VALUES (?, ?, ?, 'created', ?)")
        .bind(newId(), newId_, userId, `Back in the pipeline after a delivery attempt: ${reasonText}`),
      // The building's open notes still apply to the next try.
      c.env.DB.prepare("UPDATE scheduling_notes SET job_id = ? WHERE job_id = ? AND done_at IS NULL").bind(newId_, job.id),
    ]);
  } else if (job.job_type !== "delivery_attempt") {
    await closeNotes(c.env.DB, job.id, userId);
  }
  await logEvent(c.env.DB, job.id, userId, "approved", recordOnly ? "Approved (recorded only, no expense)" : `Approved $${(total / 100).toFixed(2)}${draft.lines.length > 1 ? ` (${draft.lines.length} expenses)` : ""}`);
  return respondJob(c, (await getJob(c.env.DB, job.id))!, true);
});

/**
 * Reopen an approved job to fix it (wrong job type, serial, miles...): its expenses are removed and it goes back to Pending,
 * where it can be edited and approved again. If it was already entered in NetSuite, that entry has to be fixed there by hand.
 */
jobRoutes.post("/:id/reopen", requirePermission("approveExpenses"), async (c) => {
  const user = c.get("user");
  const job = await getJob(c.env.DB, c.req.param("id"));
  if (!job) return c.json({ error: "Job not found." }, 404);
  if (job.stage !== "approved") return c.json({ error: "Only approved jobs can be reopened." }, 400);
  const b = await c.req.json().catch(() => ({}));
  const exp = await expensesFor(c.env.DB, [job.id]);
  const entered = exp.some((e) => e.enteredAt);
  if (entered && !b.force) {
    return c.json({ error: "This expense is already marked entered in NetSuite. Reopen anyway? You'll need to fix or delete it in NetSuite too.", entered: true }, 409);
  }
  const reason = str(b.reason, 300) ?? "";
  const was = exp.length ? exp.map((e) => `$${(e.amountCents / 100).toFixed(2)}`).join(" + ") : "no expense";
  await c.env.DB.batch([
    c.env.DB.prepare("DELETE FROM expenses WHERE job_id = ?").bind(job.id),
    c.env.DB.prepare("UPDATE jobs SET stage = 'submitted', approved_at = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND stage = 'approved'").bind(job.id),
  ]);
  await logEvent(c.env.DB, job.id, user.id, "reopened",
    `Reopened to edit the expense (was ${JOB_TYPE_LABELS[job.job_type as keyof typeof JOB_TYPE_LABELS]}, ${was}${entered ? ", already in NetSuite" : ""})${reason ? `: ${reason}` : ""}`);
  return respondJob(c, (await getJob(c.env.DB, job.id))!, true);
});

jobRoutes.post("/:id/read-photos", requirePermission("approveExpenses"), async (c) => {
  const job = await getJob(c.env.DB, c.req.param("id"));
  if (!job) return c.json({ error: "Job not found." }, 404);
  if (job.stage === "approved") return c.json({ error: "This job is already approved." }, 400);
  await readJobPhotos(c.env, job.id, c.get("user").id);
  return respondJob(c, (await getJob(c.env.DB, job.id))!, true);
});

jobRoutes.post("/:id/send-back", requirePermission("approveExpenses"), async (c) => {
  const job = await getJob(c.env.DB, c.req.param("id"));
  if (!job) return c.json({ error: "Job not found." }, 404);
  if (job.stage !== "submitted") return c.json({ error: "Only submitted jobs can be sent back." }, 400);
  const b = await c.req.json().catch(() => ({}));
  const reason = (str(b.reason, 500) ?? "").trim();
  if (!reason) return c.json({ error: "Write why you're sending it back, so the driver knows what to fix." }, 400);
  await c.env.DB.prepare(
    `UPDATE jobs SET stage = 'scheduled', submitted_at = NULL, sent_back_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), sent_back_reason = ?,
       office_notes = ? WHERE id = ?`,
  )
    .bind(reason, `Sent back: ${reason}\n${job.office_notes}`.trim(), job.id)
    .run();
  await logEvent(c.env.DB, job.id, c.get("user").id, "sent_back", reason ? `Sent back to driver: ${reason}` : "Sent back to driver");
  return respondJob(c, (await getJob(c.env.DB, job.id))!, true);
});

jobRoutes.post("/:id/entered", requirePermission("approveExpenses"), async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const entered = b.entered !== false;
  const res = await c.env.DB.prepare(
    "UPDATE expenses SET entered_at = CASE WHEN ? THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ELSE NULL END WHERE job_id = ?",
  ).bind(entered ? 1 : 0, c.req.param("id")).run();
  if (!res.meta.changes) return c.json({ error: "No approved expenses on this job." }, 404);
  await logEvent(c.env.DB, c.req.param("id"), c.get("user").id, "entered", entered ? "Marked entered in NetSuite" : "Unmarked entered in NetSuite");
  return c.json({ ok: true });
});

// ---------- Lists ----------


/** A driver's own schedule for a date range. Never includes pipeline jobs or other drivers. */
/** The driver's jobs that rolled back unsubmitted and still need them (for the urgent banner). */
listRoutes.get("/my/missed", async (c) => {
  const user = c.get("user");
  const { results } = await c.env.DB.prepare(
    `SELECT id, customer_name, missed_date, missed_at, stage, missed_dismissed_at FROM jobs
     WHERE stage = 'pipeline' AND missed_dismissed_at IS NULL AND missed_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days') AND (missed_driver_id = ? OR missed_helper_id = ?)
     ORDER BY missed_date`,
  ).bind(user.id, user.id).all<{ id: string; customer_name: string; missed_date: string; missed_at: string; stage: string; missed_dismissed_at: null }>();
  const { results: back } = await c.env.DB.prepare(
    `SELECT id, customer_name, scheduled_date, sent_back_reason FROM jobs WHERE stage = 'scheduled' AND sent_back_at IS NOT NULL AND (driver_id = ? OR helper_driver_id = ?) ORDER BY sent_back_at`,
  ).bind(user.id, user.id).all<{ id: string; customer_name: string; scheduled_date: string | null; sent_back_reason: string }>();
  return c.json([
    ...back.map((r) => ({ id: r.id, kind: "sent_back", customerName: r.customer_name, missedDate: r.scheduled_date ?? "", reason: r.sent_back_reason, lateUntil: null })),
    ...results.map((r) => ({ id: r.id, kind: "missed", customerName: r.customer_name, missedDate: r.missed_date, reason: "", lateUntil: lateUntil(r as unknown as JobRow) })),
  ]);
});

/** The driver says they didn't do a missed job: the banner goes away and the office sees it in the history. */
listRoutes.post("/my/missed/:id/not-mine", async (c) => {
  const user = c.get("user");
  const job = await getJob(c.env.DB, c.req.param("id"));
  if (!job || (job.missed_driver_id !== user.id && job.missed_helper_id !== user.id)) return c.json({ error: "Job not found." }, 404);
  await c.env.DB.prepare("UPDATE jobs SET missed_dismissed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), missed_seen_at = NULL WHERE id = ?").bind(job.id).run();
  await logEvent(c.env.DB, job.id, user.id, "schedule", `${user.name} says they didn't do this job (it was on their calendar ${job.missed_date})`);
  return c.json({ ok: true });
});

listRoutes.get("/my/schedule", async (c) => {
  await rollOverMissedJobs(c.env);
  const user = c.get("user");
  const today = localToday(c.env.TIMEZONE);
  const from = isIsoDate(c.req.query("from")) ? c.req.query("from")! : today;
  const to = isIsoDate(c.req.query("to")) ? c.req.query("to")! : from;
  const { results } = await c.env.DB.prepare(
    `${JOB_SELECT} WHERE (j.driver_id = ?1 OR j.helper_driver_id = ?1) AND j.stage != 'pipeline' AND j.scheduled_date BETWEEN ?2 AND ?3
     ORDER BY j.scheduled_date, j.sort_order, j.created_at`,
  )
    .bind(user.id, from, to)
    .all<JobRow>();
  const photos = await photosForJobs(c.env.DB, results.map((j) => j.id));
  const { results: notes } = await c.env.DB.prepare(
    `${NOTE_SELECT} WHERE n.date BETWEEN ? AND ? AND (n.driver_id = ? OR n.driver_id IS NULL) ORDER BY n.date, n.sort_order, n.created_at`,
  ).bind(from, to, user.id).all();
  return c.json({ today, from, to, jobs: results.map((j) => toDriverJob(j, photos)), notes: notes.map((n) => toNote(n as unknown as Parameters<typeof toNote>[0])) });
});

/** A driver's own submitted jobs from the last 60 days. */
listRoutes.get("/my/log", async (c) => {
  const user = c.get("user");
  const { results } = await c.env.DB.prepare(
    `${JOB_SELECT} WHERE (j.driver_id = ?1 OR j.helper_driver_id = ?1) AND j.stage IN ('submitted','approved') AND j.submitted_at >= ?2 ORDER BY j.submitted_at DESC`,
  )
    .bind(user.id, driverLogCutoffIso())
    .all<JobRow>();
  const photos = await photosForJobs(c.env.DB, results.map((j) => j.id));
  return c.json({ today: localToday(c.env.TIMEZONE), jobs: results.map((j) => toDriverJob(j, photos)) });
});

listRoutes.get("/pending", requirePermission("viewPendingExpenses"), async (c) => {
  const { results } = await c.env.DB.prepare(`${JOB_SELECT} WHERE j.stage = 'submitted' ORDER BY j.submitted_at`).all<JobRow>();
  const photos = await photosForJobs(c.env.DB, results.map((j) => j.id));
  const pricing = await loadPricing(c.env.DB);
  return c.json(results.map((j) => ({ ...toOfficeJob(j, photos), draft: draftForJob(j, pricing) })));
});

listRoutes.get("/completed", requirePermission("viewFinancial"), async (c) => {
  const { results } = await c.env.DB.prepare(`${JOB_SELECT} WHERE j.stage = 'approved' ORDER BY j.approved_at DESC LIMIT 500`).all<JobRow>();
  const [photos, expenses] = await Promise.all([photosForJobs(c.env.DB, results.map((j) => j.id)), expensesFor(c.env.DB, results.map((j) => j.id))]);
  return c.json(results.map((j) => ({ ...toOfficeJob(j, photos), expenses: expenses.filter((e) => e.jobId === j.id) })));
});

/** Lot names used before, to suggest when a driver fills in "lot taken to". */
listRoutes.get("/lots", async (c) => {
  const [used, lots] = await Promise.all([
    c.env.DB.prepare(
      "SELECT lot_taken_to AS name, COUNT(*) AS n FROM jobs WHERE lot_taken_to != '' GROUP BY lot_taken_to COLLATE NOCASE ORDER BY n DESC LIMIT 30",
    ).all<{ name: string }>(),
    loadLots(c.env.DB),
  ]);
  // Names used before first, then the Premier lots we know about.
  const names = [...used.results.map((r) => r.name), ...lots.map((l) => l.name)];
  return c.json([...new Map(names.map((n) => [n.toLowerCase(), n])).values()]);
});

/** Premier lots with addresses and map locations (office). */
listRoutes.get("/lots/map", requirePermission("viewPipeline"), async (c) => c.json(await loadLots(c.env.DB)));

// ---------- Photos ----------

export const photoRoutes = new Hono<AppEnv>();

async function photoWithJob(c: C) {
  const photo = await c.env.DB.prepare("SELECT id, job_id, r2_key, content_type FROM job_photos WHERE id = ?")
    .bind(c.req.param("id"))
    .first<{ id: string; job_id: string; r2_key: string; content_type: string }>();
  if (!photo) return null;
  const job = await getJob(c.env.DB, photo.job_id);
  if (!job || !canSee(c.get("user"), job)) return null;
  return { photo, job };
}

photoRoutes.get("/:id", async (c) => {
  const found = await photoWithJob(c);
  if (!found) return c.json({ error: "Not found." }, 404);
  const obj = await c.env.FILES.get(found.photo.r2_key);
  if (!obj) return c.json({ error: "Not found." }, 404);
  const headers: Record<string, string> = { "content-type": found.photo.content_type, "cache-control": "private, max-age=86400" };
  // ?download=Linda-Hargrove-1 saves the photo as a file with that name (for attaching to the NetSuite expense).
  const dl = c.req.query("download");
  if (dl !== undefined) {
    const ext = found.photo.content_type.split("/")[1]?.replace("jpeg", "jpg") ?? "jpg";
    const name = (dl || "photo").replace(/[^A-Za-z0-9 _-]/g, "").trim().replace(/\s+/g, "-").slice(0, 80) || "photo";
    headers["content-disposition"] = `attachment; filename="${name}.${ext}"`;
  }
  return new Response(obj.body, { headers });
});

photoRoutes.delete("/:id", requirePermission("submitJobs"), async (c) => {
  const found = await photoWithJob(c);
  if (!found) return c.json({ error: "Not found." }, 404);
  if (!canWork(c.get("user"), found.job)) return c.json({ error: "This job is locked." }, 400);
  await c.env.FILES.delete(found.photo.r2_key);
  await c.env.DB.prepare("DELETE FROM job_photos WHERE id = ?").bind(found.photo.id).run();
  return c.json({ ok: true });
});
