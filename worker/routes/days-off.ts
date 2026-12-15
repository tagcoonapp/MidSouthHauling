import { Hono } from "hono";
import { requirePermission } from "../auth";
import type { AppEnv } from "../env";

// Days with no hauling. Anyone signed in can see them; only schedulers turn them on or off.
export const daysOffRoutes = new Hono<AppEnv>();
const isDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

daysOffRoutes.get("/", async (c) => {
  const from = c.req.query("from"), to = c.req.query("to");
  const { results } = isDate(from) && isDate(to)
    ? await c.env.DB.prepare("SELECT date, note FROM days_off WHERE date BETWEEN ? AND ? ORDER BY date").bind(from, to).all<{ date: string; note: string }>()
    : await c.env.DB.prepare("SELECT date, note FROM days_off WHERE date >= date('now', '-7 days') ORDER BY date").all<{ date: string; note: string }>();
  return c.json(results);
});

daysOffRoutes.put("/:date", requirePermission("editSchedule"), async (c) => {
  const date = c.req.param("date");
  if (!isDate(date)) return c.json({ error: "Bad date." }, 400);
  const b = await c.req.json().catch(() => ({}));
  const note = typeof b.note === "string" ? b.note.trim().slice(0, 80) : "";
  await c.env.DB.prepare("INSERT INTO days_off (date, note) VALUES (?, ?) ON CONFLICT(date) DO UPDATE SET note = excluded.note").bind(date, note).run();
  return c.json({ date, note });
});

daysOffRoutes.delete("/:date", requirePermission("editSchedule"), async (c) => {
  await c.env.DB.prepare("DELETE FROM days_off WHERE date = ?").bind(c.req.param("date")).run();
  return c.json({ ok: true });
});
