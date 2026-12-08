// Driver pay: what each approved job pays its driver, payouts, and the weekly Friday 11:59 PM cutoff.
import type { JobType, KeptPaidTo, PayJob, Payout } from "../shared/domain";
import { driverPay } from "../shared/pay";
import { newId } from "./auth";
import { addDays, localToday } from "./dates";
import type { Env } from "./env";

interface PayJobRow {
  id: string; scheduled_date: string | null; approved_at: string | null; customer_name: string; job_type: string; serial: string;
  driver_id: string | null; driver_name: string | null; driver_color: string | null; miles: number | null;
  kept_paid_in_full: number | null; kept_paid_to: string | null; escort_cents: number | null;
  pay_paid_at: string | null; pay_cents: number | null; pay_basis: string | null; pay_override_cents: number | null; payout_id: string | null;
  collected_cents: number | null; collected_method: string | null;
  pay_haul_pct: number | null; pay_repo_pct: number | null;
}

/** The job date used for accounting: the day it was hauled (or approved, if it was never on the calendar). */
export const JOB_DATE = "COALESCE(j.scheduled_date, substr(j.approved_at, 1, 10))";

const usd = (c: number) => `$${(c / 100).toFixed(2)}`;

/** Approved jobs with what they pay the driver. Paid jobs keep the amount frozen when they were paid; a typed amount wins over the rate. */
export async function payJobs(db: D1Database, where: string, binds: unknown[]): Promise<PayJob[]> {
  const { results } = await db.prepare(
    `SELECT j.id, j.scheduled_date, j.approved_at, j.customer_name, j.job_type, j.serial, j.driver_id, j.miles,
            j.kept_paid_in_full, j.kept_paid_to, j.escort_cents, j.pay_paid_at, j.pay_cents, j.pay_basis, j.pay_override_cents, j.payout_id,
            j.collected_cents, j.collected_method, u.name AS driver_name, u.color AS driver_color, u.pay_haul_pct, u.pay_repo_pct
     FROM jobs j LEFT JOIN users u ON u.id = j.driver_id
     WHERE j.stage = 'approved' AND ${where} ORDER BY ${JOB_DATE}, j.approved_at`,
  ).bind(...binds).all<PayJobRow>();
  const lines: { job_id: string; kind: "main" | "fuel"; amount_cents: number }[] = [];
  for (let i = 0; i < results.length; i += 50) {
    const ids = results.slice(i, i + 50).map((r) => r.id);
    const { results: ex } = await db.prepare(`SELECT job_id, kind, amount_cents FROM expenses WHERE job_id IN (${ids.map(() => "?").join(",")})`)
      .bind(...ids).all<{ job_id: string; kind: "main" | "fuel"; amount_cents: number }>();
    lines.push(...ex);
  }
  return results.map((r) => {
    const mine = lines.filter((l) => l.job_id === r.id).map((l) => ({ kind: l.kind, amountCents: l.amount_cents }));
    const jobType = r.job_type as JobType;
    const live = driverPay(
      { jobType, keptPaidInFull: r.kept_paid_in_full === null ? null : !!r.kept_paid_in_full, escortCents: r.escort_cents },
      mine, { haulPct: r.pay_haul_pct, repoPct: r.pay_repo_pct },
    );
    const frozen = r.pay_paid_at && r.pay_cents !== null;
    const edited = r.pay_override_cents !== null;
    const calcCents = r.driver_id ? live.cents : null;
    const payCents = frozen ? r.pay_cents : edited ? r.pay_override_cents : calcCents;
    const payBasis = frozen ? (r.pay_basis ?? "")
      : edited ? `Set by hand${calcCents !== null ? ` (calculated ${usd(calcCents)})` : ""}`
      : r.driver_id ? live.basis : "No driver on this job";
    return {
      id: r.id,
      date: r.scheduled_date ?? (r.approved_at ?? "").slice(0, 10),
      customerName: r.customer_name, jobType, serial: r.serial,
      driverId: r.driver_id, driverName: r.driver_name, driverColor: r.driver_color, miles: r.miles,
      expensedCents: mine.reduce((t, l) => t + l.amountCents, 0),
      fuelLineCents: mine.filter((l) => l.kind === "fuel").reduce((t, l) => t + l.amountCents, 0),
      payCents, payBasis, calcCents, payEdited: edited,
      payPaidAt: r.pay_paid_at,
      payoutId: r.payout_id,
      collectedCents: r.collected_cents, collectedMethod: r.collected_method,
      keptPaidTo: (r.kept_paid_to === "driver" || r.kept_paid_to === "bhr" ? r.kept_paid_to : null) as KeptPaidTo | null,
    };
  });
}

/** Mark jobs paid: one payout per driver, amounts frozen. Jobs with no amount (rate not set) are left owed. */
export async function payOut(db: D1Database, jobs: PayJob[], kind: "weekly" | "manual", periodEnd: string, userId: string | null): Promise<number> {
  const payable = jobs.filter((j) => j.driverId && j.payCents !== null && !j.payPaidAt);
  const byDriver = new Map<string, PayJob[]>();
  for (const j of payable) byDriver.set(j.driverId!, [...(byDriver.get(j.driverId!) ?? []), j]);
  const stmts: D1PreparedStatement[] = [];
  for (const [driverId, js] of byDriver) {
    const id = newId();
    stmts.push(db.prepare("INSERT INTO payouts (id, driver_id, period_end, paid_at, kind, created_by) VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?, ?)")
      .bind(id, driverId, periodEnd, kind, userId));
    for (const j of js) {
      stmts.push(db.prepare("UPDATE jobs SET pay_paid_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), pay_cents = ?, pay_basis = ?, payout_id = ? WHERE id = ? AND pay_paid_at IS NULL")
        .bind(j.payCents, j.payBasis, id, j.id));
    }
  }
  for (let i = 0; i < stmts.length; i += 90) await db.batch(stmts.slice(i, i + 90));
  return payable.length;
}

/** Hour and weekday in the business's time zone. */
function localParts(timeZone: string, now: Date) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(now).map((x) => [x.type, x.value]));
  return { weekday: p.weekday as string, minutes: Number(p.hour) * 60 + Number(p.minute) };
}

/** The Friday of the most recent pay cutoff (Friday 11:59 PM local) that has already passed. */
export function lastCutoff(timeZone: string, now = new Date()): string {
  const today = localToday(timeZone, now);
  const { weekday, minutes } = localParts(timeZone, now);
  const back = { Sat: 1, Sun: 2, Mon: 3, Tue: 4, Wed: 5, Thu: 6, Fri: minutes >= 23 * 60 + 59 ? 0 : 7 }[weekday] ?? 7;
  return addDays(today, -back);
}

/** The pay week now open: Saturday after the last cutoff through the next Friday. */
export function currentPayWeek(timeZone: string, now = new Date()): { start: string; end: string } {
  const last = lastCutoff(timeZone, now);
  return { start: addDays(last, 1), end: addDays(last, 7) };
}

/**
 * Friday 11:59 PM: everything still owed is marked paid as that week's payout, so each week starts at $0.
 * Safe to call any time (cron, page loads): each Friday runs once.
 */
export async function runPayday(env: Env, now = new Date()): Promise<number> {
  const friday = lastCutoff(env.TIMEZONE, now);
  const claim = await env.DB.prepare("INSERT OR IGNORE INTO pay_runs (period_end, ran_at) VALUES (?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))").bind(friday).run();
  if (!claim.meta.changes) return 0;
  const owed = await payJobs(env.DB, "j.pay_paid_at IS NULL AND j.driver_id IS NOT NULL", []);
  const n = await payOut(env.DB, owed, "weekly", friday, null);
  console.log(`payday ${friday}: ${n} jobs marked paid`);
  return n;
}

export async function listPayouts(db: D1Database, limit = 60): Promise<Payout[]> {
  const { results } = await db.prepare(
    `SELECT p.id, p.driver_id, p.period_end, p.paid_at, p.kind, u.name AS driver_name, u.color AS driver_color, c.name AS by_name,
            COUNT(j.id) AS job_count, COALESCE(SUM(j.pay_cents), 0) AS total_cents
     FROM payouts p JOIN users u ON u.id = p.driver_id LEFT JOIN users c ON c.id = p.created_by LEFT JOIN jobs j ON j.payout_id = p.id
     GROUP BY p.id HAVING COALESCE(SUM(j.pay_cents), 0) > 0 ORDER BY p.paid_at DESC LIMIT ?`,
  ).bind(limit).all<{ id: string; driver_id: string; period_end: string; paid_at: string; kind: string; driver_name: string; driver_color: string; by_name: string | null; job_count: number; total_cents: number }>();
  return results.map((r) => ({
    id: r.id, driverId: r.driver_id, driverName: r.driver_name, driverColor: r.driver_color, periodEnd: r.period_end, paidAt: r.paid_at,
    kind: r.kind === "weekly" ? "weekly" : "manual", byName: r.by_name, jobCount: r.job_count, totalCents: r.total_cents,
  }));
}
