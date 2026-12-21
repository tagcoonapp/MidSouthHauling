import { Hono } from "hono";
import { lotFromName, matchLot, mileageFeeCents } from "../../shared/domain";
import { roadMiles } from "../../shared/route";
import { requirePermission } from "../auth";
import type { AppEnv } from "../env";
import { loadLots } from "../geocode";

// Deliveries (New / Used, not shop builds) more than 50 road miles from the building's lot.
export const FAR_MILES = 50;
export const farRoutes = new Hono<AppEnv>();
farRoutes.use("*", requirePermission("editSchedule"));

/** Road miles between two points from the OSRM router; straight line × 1.3 if it can't answer. */
async function drivingMiles(a: { lat: number; lng: number }, b: { lat: number; lng: number }): Promise<{ miles: number; road: boolean }> {
  try {
    const res = await fetch(`https://router.project-osrm.org/route/v1/driving/${a.lng},${a.lat};${b.lng},${b.lat}?overview=false`,
      { headers: { "user-agent": "hauling-scheduler/1.0" }, signal: AbortSignal.timeout(8_000) });
    const d = (await res.json()) as { code?: string; routes?: { distance: number }[] };
    if (d.code === "Ok" && d.routes?.[0]) return { miles: d.routes[0].distance / 1609.344, road: true };
  } catch { /* fall back below */ }
  return { miles: roadMiles(a, b), road: false };
}

interface Row { id: string; customer_name: string; job_type: string; stage: string; scheduled_date: string | null; lat: number; lng: number;
  delivery_miles: number | null; delivery_miles_key: string | null; far_seen_at: string | null }

/** Work out one job's road miles if its address or lot changed. True when it called the router. */
async function updateMiles(db: D1Database, r: Row, lots: Awaited<ReturnType<typeof loadLots>>): Promise<boolean> {
  const lot = matchLot(lotFromName(r.customer_name), lots);
  if (!lot || lot.lat === null || lot.lng === null) return false;
  const key = `${r.lat.toFixed(4)},${r.lng.toFixed(4)}|${lot.id}`;
  if (r.delivery_miles_key === key) return false;
  const { miles } = await drivingMiles({ lat: lot.lat, lng: lot.lng }, { lat: r.lat, lng: r.lng });
  r.delivery_miles = Math.round(miles);
  r.far_seen_at = null;
  await db.prepare("UPDATE jobs SET delivery_miles = ?, delivery_miles_key = ?, far_seen_at = NULL WHERE id = ?").bind(r.delivery_miles, key, r.id).run();
  return true;
}

/** One job (when it's opened): its miles from the lot (worked out now if needed) and the mileage fee. */
farRoutes.get("/job/:id", async (c) => {
  const r = await c.env.DB.prepare(
    "SELECT id, customer_name, job_type, stage, scheduled_date, lat, lng, delivery_miles, delivery_miles_key, far_seen_at, mileage_fee_off FROM jobs WHERE id = ?",
  ).bind(c.req.param("id")).first<Row & { mileage_fee_off: number }>();
  if (!r || (r.job_type !== "new" && r.job_type !== "used")) return c.json({ miles: null, feeCents: 0, off: false, lot: "" });
  const lots = await loadLots(c.env.DB);
  if (r.lat !== null && r.lng !== null) await updateMiles(c.env.DB, r, lots);
  const lot = matchLot(lotFromName(r.customer_name), lots);
  return c.json({ miles: r.delivery_miles, feeCents: mileageFeeCents(r.delivery_miles), off: !!r.mileage_fee_off, lot: lot?.name ?? "" });
});

/** Remove (or put back) the mileage fee on one job. */
farRoutes.post("/job/:id/fee", async (c) => {
  const b = await c.req.json().catch(() => ({}));
  await c.env.DB.prepare("UPDATE jobs SET mileage_fee_off = ? WHERE id = ?").bind(b.off ? 1 : 0, c.req.param("id")).run();
  return c.json({ ok: true });
});

/** Work out miles for any delivery whose address or lot changed (a few at a time), then list the far ones not yet seen. */
farRoutes.get("/", async (c) => {
  const db = c.env.DB;
  const { results } = await db.prepare(
    `SELECT id, customer_name, job_type, stage, scheduled_date, lat, lng, delivery_miles, delivery_miles_key, far_seen_at FROM jobs
     WHERE stage IN ('pipeline','scheduled') AND job_type IN ('new','used') AND lat IS NOT NULL AND lng IS NOT NULL`,
  ).all<Row>();
  const lots = await loadLots(db);
  let worked = 0;
  for (const r of results) {
    if (worked >= 15) break;
    if (await updateMiles(db, r, lots)) worked++;
  }
  const far = results.filter((r) => (r.delivery_miles ?? 0) > FAR_MILES && !r.far_seen_at);
  return c.json(far.map((r) => ({
    id: r.id, customerName: r.customer_name, jobType: r.job_type, stage: r.stage, scheduledDate: r.scheduled_date,
    miles: r.delivery_miles, lot: matchLot(lotFromName(r.customer_name), lots)?.name ?? "",
  })));
});

farRoutes.post("/:id/seen", async (c) => {
  await c.env.DB.prepare("UPDATE jobs SET far_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").bind(c.req.param("id")).run();
  return c.json({ ok: true });
});
