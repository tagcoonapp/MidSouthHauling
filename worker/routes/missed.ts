import { Hono } from "hono";
import { requirePermission } from "../auth";
import type { AppEnv } from "../env";

// Jobs that rolled back to the pipeline because the driver never submitted them, until the scheduler has seen them.
export const missedRoutes = new Hono<AppEnv>();
missedRoutes.use("*", requirePermission("editSchedule"));

missedRoutes.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT j.id, j.customer_name AS customerName, j.missed_date AS missedDate, j.job_type AS jobType, j.missed_dismissed_at AS notMineAt,
       (SELECT detail FROM job_events e WHERE e.job_id = j.id AND e.kind = 'schedule' AND e.detail LIKE 'Not submitted%' ORDER BY e.created_at DESC LIMIT 1) AS detail
     FROM jobs j WHERE j.missed_seen_at IS NULL AND j.missed_date IS NOT NULL AND j.stage = 'pipeline' ORDER BY j.missed_date`,
  ).all();
  return c.json(results);
});

missedRoutes.post("/seen", async (c) => {
  await c.env.DB.prepare("UPDATE jobs SET missed_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE missed_seen_at IS NULL AND missed_date IS NOT NULL").run();
  return c.json({ ok: true });
});
