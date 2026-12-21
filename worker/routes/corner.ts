import { Hono, type MiddlewareHandler } from "hono";
import { newId } from "../auth";
import type { AppEnv } from "../env";

// Jason's Corner: Brett (scheduler), Jeff and Jason (owners) talk to each other. Drivers can't reach any of it.
export const cornerRoutes = new Hono<AppEnv>();
const officeOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get("user").role === "driver") return c.json({ error: "Not found." }, 404);
  await next();
};
cornerRoutes.use("*", officeOnly);

const lastSeen = async (db: D1Database, userId: string) =>
  (await db.prepare("SELECT last_seen_at FROM corner_reads WHERE user_id = ?").bind(userId).first<{ last_seen_at: string }>())?.last_seen_at ?? "";

/** How many messages from the others this person hasn't seen. */
cornerRoutes.get("/unread", async (c) => {
  const me = c.get("user").id;
  const r = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM corner_messages WHERE user_id <> ? AND created_at > ?").bind(me, await lastSeen(c.env.DB, me)).first<{ n: number }>();
  return c.json({ unread: r?.n ?? 0 });
});

/** The latest 300 messages, oldest first, and when this person last looked (to mark the new ones). */
cornerRoutes.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT m.id, m.text, m.created_at AS createdAt, m.user_id AS userId, u.name, u.color FROM corner_messages m JOIN users u ON u.id = m.user_id
     ORDER BY m.created_at DESC LIMIT 300`,
  ).all();
  return c.json({ messages: results.reverse(), lastSeen: await lastSeen(c.env.DB, c.get("user").id) });
});

cornerRoutes.post("/", async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const text = typeof b.text === "string" ? b.text.trim().slice(0, 4000) : "";
  if (!text) return c.json({ error: "Write something first." }, 400);
  const me = c.get("user").id;
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO corner_messages (id, user_id, text) VALUES (?, ?, ?)").bind(newId(), me, text),
    // Your own message counts as seen by you.
    c.env.DB.prepare("INSERT INTO corner_reads (user_id, last_seen_at) VALUES (?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) ON CONFLICT(user_id) DO UPDATE SET last_seen_at = excluded.last_seen_at").bind(me),
  ]);
  return c.json({ ok: true }, 201);
});

/** Opening the page marks everything seen, for this person only. */
cornerRoutes.post("/seen", async (c) => {
  await c.env.DB.prepare("INSERT INTO corner_reads (user_id, last_seen_at) VALUES (?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) ON CONFLICT(user_id) DO UPDATE SET last_seen_at = excluded.last_seen_at")
    .bind(c.get("user").id).run();
  return c.json({ ok: true });
});
