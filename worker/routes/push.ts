import { Hono } from "hono";
import { newId } from "../auth";
import type { AppEnv } from "../env";
import { pushReady, pushToUsers } from "../push";

// Phone notifications: each signed-in phone turns them on for itself.
export const pushRoutes = new Hono<AppEnv>();

/** The public key the phone needs to sign up, and whether this account gets order notifications. */
pushRoutes.get("/", async (c) => {
  const user = c.get("user");
  const u = await c.env.DB.prepare("SELECT push_orders FROM users WHERE id = ?").bind(user.id).first<{ push_orders: number }>();
  const n = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?").bind(user.id).first<{ n: number }>();
  return c.json({ ready: pushReady(c.env), publicKey: c.env.VAPID_PUBLIC ?? null, orders: !!u?.push_orders, phones: n?.n ?? 0 });
});

pushRoutes.post("/subscribe", async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const endpoint = typeof b.endpoint === "string" && /^https:\/\//.test(b.endpoint) ? b.endpoint.slice(0, 1000) : "";
  const p256dh = typeof b.keys?.p256dh === "string" ? b.keys.p256dh.slice(0, 200) : "";
  const auth = typeof b.keys?.auth === "string" ? b.keys.auth.slice(0, 100) : "";
  if (!endpoint || !p256dh || !auth) return c.json({ error: "Couldn't turn on notifications on this phone." }, 400);
  const device = (c.req.header("user-agent") ?? "").slice(0, 200);
  await c.env.DB.prepare(
    `INSERT INTO push_subscriptions (id, user_id, endpoint, p256dh, auth, device) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, device = excluded.device`,
  ).bind(newId(), c.get("user").id, endpoint, p256dh, auth, device).run();
  return c.json({ ok: true });
});

pushRoutes.post("/unsubscribe", async (c) => {
  const b = await c.req.json().catch(() => ({}));
  if (typeof b.endpoint === "string") await c.env.DB.prepare("DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?").bind(b.endpoint, c.get("user").id).run();
  return c.json({ ok: true });
});

/** Send a test notification to this account's phones. */
pushRoutes.post("/test", async (c) => {
  const n = await pushToUsers(c.env, [c.get("user").id], { title: "Mid South Hauling", body: "Notifications are on for this phone. ✓", url: "/", tag: "test" });
  if (!n) return c.json({ error: "Nothing was delivered. Turn notifications on from the home-screen app on your phone first." }, 400);
  return c.json({ ok: true, sent: n });
});
