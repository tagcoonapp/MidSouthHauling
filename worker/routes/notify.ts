import { Hono } from "hono";
import type { CustomerMessage } from "../../shared/domain";
import { requirePermission } from "../auth";
import type { AppEnv } from "../env";
import { FROM_EMAIL, REPLY_TO, OFFICE_PHONE, emailReady, messageFor, notifyJob, notifySettings, sendEmail, sendSms, smsReady, toE164, validEmail } from "../notify";

export const notifyRoutes = new Hono<AppEnv>();
notifyRoutes.use("*", requirePermission("editSchedule"));

interface Row { id: string; job_id: string | null; customer_name: string | null; channel: "email" | "sms"; to_addr: string; status: "sent" | "failed"; detail: string; body: string; sent_by_name: string | null; created_at: string }
const toMsg = (r: Row): CustomerMessage => ({
  id: r.id, jobId: r.job_id, customerName: r.customer_name, channel: r.channel, to: r.to_addr, status: r.status,
  detail: r.detail, body: r.body, sentByName: r.sent_by_name, createdAt: r.created_at,
});
const SELECT = `SELECT m.*, j.customer_name, u.name AS sent_by_name FROM customer_messages m
  LEFT JOIN jobs j ON j.id = m.job_id LEFT JOIN users u ON u.id = m.sent_by`;

/** Switches, whether each sender is set up, a sample of the wording, and recent messages. */
notifyRoutes.get("/", async (c) => {
  const on = await notifySettings(c.env.DB);
  const { results } = await c.env.DB.prepare(`${SELECT} ORDER BY m.created_at DESC LIMIT 100`).all<Row>();
  return c.json({
    email: { on: on.email, ready: emailReady(c.env), from: FROM_EMAIL, replyTo: REPLY_TO },
    sms: { on: on.sms, ready: smsReady(c.env), from: c.env.TWILIO_FROM ?? null },
    officePhone: OFFICE_PHONE,
    samples: {
      delivery: messageFor({ customer_name: "William Temples | Moody", job_type: "new" }),
      shopBuild: messageFor({ customer_name: "Dana Hill | South Fulton", job_type: "shop_build" }),
      privateMove: messageFor({ customer_name: "Rex Owens", job_type: "private_move" }),
    },
    messages: results.map(toMsg),
  });
});

notifyRoutes.put("/", async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const stmts: D1PreparedStatement[] = [];
  for (const [k, key] of [["email", "notifyEmail"], ["sms", "notifySms"]] as const) {
    if (typeof b[k] !== "boolean") continue;
    if (b[k] && !(k === "email" ? emailReady(c.env) : smsReady(c.env))) return c.json({ error: k === "email" ? "Email sending isn't set up yet." : "Texting isn't set up yet." }, 400);
    stmts.push(c.env.DB.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").bind(key, b[k] ? "1" : "0"));
  }
  if (stmts.length) await c.env.DB.batch(stmts);
  return c.json(await notifySettings(c.env.DB));
});

/** Send the sample message to your own email or phone. */
notifyRoutes.post("/test", async (c) => {
  const b = await c.req.json().catch(() => ({}));
  const m = messageFor({ customer_name: c.get("user").name, job_type: "new" });
  try {
    if (b.channel === "email") {
      const to = typeof b.to === "string" ? b.to.trim() : "";
      if (!validEmail(to)) return c.json({ error: "Enter an email address." }, 400);
      await sendEmail(c.env, to, { subject: `Test: ${m.subject}`, text: m.text, html: m.html });
      return c.json({ ok: true, to });
    }
    const to = toE164(typeof b.to === "string" ? b.to : "");
    if (!to) return c.json({ error: "Enter a 10-digit cell number." }, 400);
    await sendSms(c.env, to, `(Test) ${m.sms}`, m.mediaUrl);
    return c.json({ ok: true, to });
  } catch (e) {
    return c.json({ error: e instanceof Error ? e.message : "Couldn't send." }, 400);
  }
});

notifyRoutes.get("/jobs/:id", async (c) => {
  const { results } = await c.env.DB.prepare(`${SELECT} WHERE m.job_id = ? ORDER BY m.created_at DESC`).bind(c.req.param("id")).all<Row>();
  return c.json({ emailReady: emailReady(c.env), smsReady: smsReady(c.env), messages: results.map(toMsg) });
});

/** Send (or resend) the message for one job now. */
notifyRoutes.post("/jobs/:id/send", async (c) => {
  const r = await notifyJob(c.env, c.req.param("id"), c.get("user").id);
  return c.json(r);
});
