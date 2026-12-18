import { newId } from "./auth";
import { localToday } from "./dates";
import type { Env } from "./env";
import { sendSms, smsReady, toE164 } from "./notify";

const longDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

/**
 * 6 PM local: text each driver who still has jobs from today not sent in. Once per driver per day.
 * Runs from two crons (23:00 and 00:00 UTC) so it lands on 6 PM in both standard and daylight time.
 */
export async function remindDriversToSubmit(env: Env, now = new Date()): Promise<number> {
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: env.TIMEZONE || "America/Chicago", hour: "numeric", hourCycle: "h23" }).format(now));
  if (hour !== 18 || !smsReady(env)) return 0;
  const today = localToday(env.TIMEZONE, now);
  const { results } = await env.DB.prepare(
    `SELECT u.id, u.name, u.phone, GROUP_CONCAT(j.customer_name, '||') AS names, COUNT(*) AS n
     FROM jobs j JOIN users u ON u.id = j.driver_id OR u.id = j.helper_driver_id
     WHERE j.stage = 'scheduled' AND j.scheduled_date = ? AND u.active = 1 AND u.phone <> ''
       AND NOT EXISTS (SELECT 1 FROM driver_reminders r WHERE r.driver_id = u.id AND r.date = ?)
     GROUP BY u.id`,
  ).bind(today, today).all<{ id: string; name: string; phone: string; names: string; n: number }>();
  let sent = 0;
  for (const d of results) {
    const who = d.names.split("||").map((n) => n.split("|")[0]!.trim()).slice(0, 4).join(", ");
    const body = `Mid South: ${d.n} job${d.n === 1 ? "" : "s"} from today still need${d.n === 1 ? "s" : ""} pictures and to be sent in (${who}). Please send ${d.n === 1 ? "it" : "them"} before the end of the night: https://midsouthsheds.com`;
    try {
      const to = toE164(d.phone);
      if (!to) { console.error("driver reminder: bad phone", d.name); continue; }
      await sendSms(env, to, body);
      await env.DB.prepare("INSERT OR IGNORE INTO driver_reminders (driver_id, date, sent_at) VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))").bind(d.id, today).run();
      sent++;
    } catch (e) { console.error("driver reminder", d.name, e); }
  }
  return sent;
}

/**
 * Jobs still "scheduled" on a day that has passed (the driver never submitted) go back to the pipeline:
 * driver and day are cleared, the missed day is kept for the tag, and the history notes it.
 * The driver's photos, answers and notes stay on the job.
 */
export async function rollOverMissedJobs(env: Env): Promise<number> {
  const today = localToday(env.TIMEZONE);
  const { results } = await env.DB.prepare(
    "SELECT j.id, j.scheduled_date, j.customer_name, u.name AS driver FROM jobs j LEFT JOIN users u ON u.id = j.driver_id WHERE j.stage = 'scheduled' AND j.scheduled_date < ? AND j.sent_back_at IS NULL LIMIT 200",
  ).bind(today).all<{ id: string; scheduled_date: string; customer_name: string; driver: string | null }>();
  if (!results.length) return 0;
  const inv = await env.DB.prepare("SELECT id FROM jobs WHERE stage = 'scheduled' AND scheduled_date < ? AND job_type = 'inv_haul' AND sent_back_at IS NULL").bind(today).all<{ id: string }>();
  const invIds = new Set(inv.results.map((r) => r.id));
  await env.DB.batch(results.flatMap((r) => invIds.has(r.id) ? [
    // INV Hauls don't live in the pipeline: carry them to today for the same driver.
    env.DB.prepare("UPDATE jobs SET scheduled_date = ?, missed_date = scheduled_date, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND stage = 'scheduled'").bind(today, r.id),
    env.DB.prepare("INSERT INTO job_events (id, job_id, user_id, kind, detail) VALUES (?, ?, NULL, 'schedule', ?)")
      .bind(newId(), r.id, `Not submitted on ${r.scheduled_date}${r.driver ? ` (${r.driver})` : ""}: moved to ${today}`),
  ] : [
    env.DB.prepare(
      `UPDATE jobs SET stage = 'pipeline', missed_date = scheduled_date, missed_seen_at = NULL,
       missed_driver_id = driver_id, missed_helper_id = helper_driver_id, missed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), missed_dismissed_at = NULL,
       scheduled_date = NULL, scheduled_time = NULL, driver_id = NULL, helper_driver_id = NULL,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND stage = 'scheduled'`,
    ).bind(r.id),
    env.DB.prepare("INSERT INTO job_events (id, job_id, user_id, kind, detail) VALUES (?, ?, NULL, 'schedule', ?)")
      .bind(newId(), r.id, `Not submitted on ${r.scheduled_date}${r.driver ? ` (${r.driver})` : ""}: moved back to the pipeline`),
    // A scheduling note, so it shows when the job is put back on the calendar.
    env.DB.prepare("INSERT INTO scheduling_notes (id, job_id, customer_name, text) VALUES (?, ?, ?, ?)")
      .bind(newId(), r.id, r.customer_name, `Was scheduled for ${longDate(r.scheduled_date)}${r.driver ? ` with ${r.driver}` : ""} but wasn't submitted.`),
  ]));
  return results.length;
}
