import { Hono } from "hono";
import type { CustomerMessage } from "../../shared/domain";
import { newId, requirePermission } from "../auth";
import type { AppEnv } from "../env";
import { FROM_EMAIL, REPLY_TO, OFFICE_PHONE, emailReady, messageFor, notifyJob, notifySettings, sendEmail, sendSms, smsReady, toE164, validEmail } from "../notify";

export const notifyRoutes = new Hono<AppEnv>();
notifyRoutes.use("*", requirePermission("editSchedule"));

interface Row { id: string; job_id: string | null; customer_name: string | null; channel: "email" | "sms"; to_addr: string; status: "sent" | "failed"; detail: string; body: string; sent_by_name: string | null; created_at: string }
const toMsg = (r: Row): CustomerMessage => ({
  id: r.id, jobId: r.job_id, customerName: r.customer_name, channel: r.channel, to: r.to_addr, status: r.status,
  detail: r.detail, body: r.body, sentByName: r.sent_by_name, createdAt: r.created_at,
});
const logTest = (db: D1Database, channel: "email" | "sms", to: string, body: string, userId: string) =>
  db.prepare("INSERT INTO customer_messages (id, job_id, channel, to_addr, status, detail, body, sent_by) VALUES (?, NULL, ?, ?, 'sent', 'test', ?, ?)")
    .bind(newId(), channel, to, body, userId).run();
const SELECT = `SELECT m.*, j.customer_name, u.name AS sent_by_name FROM customer_messages m
  LEFT JOIN jobs j ON j.id = m.job_id LEFT JOIN users u ON u.id = m.sent_by`;

/** Switches, whether each sender is set up, a sample of the wording, and recent messages. */
notifyRoutes.get("/", async (c) => {
  const on = await notifySettings(c.env.DB);
  return c.json({
    email: { on: on.email, ready: emailReady(c.env), from: FROM_EMAIL, replyTo: REPLY_TO },
    sms: { on: on.sms, ready: smsReady(c.env), from: c.env.TWILIO_FROM ?? null },
    officePhone: OFFICE_PHONE,
    samples: {
      delivery: messageFor({ customer_name: "William Temples | Moody", job_type: "new" }),
      shopBuild: messageFor({ customer_name: "Dana Hill | South Fulton", job_type: "shop_build" }),
      privateMove: messageFor({ customer_name: "Rex Owens", job_type: "private_move" }),
    },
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

/** Every email and text sent, newest first. Search by customer, email/phone, address, city or serial. */
notifyRoutes.get("/log", async (c) => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 100);
  const channel = c.req.query("channel");
  const status = c.req.query("status");
  const offset = Math.max(0, Number(c.req.query("offset")) || 0);
  const where: string[] = [];
  const binds: unknown[] = [];
  if (q) {
    const like = `%${q.replace(/[%_]/g, "")}%`;
    where.push("(j.customer_name LIKE ? OR m.to_addr LIKE ? OR j.address LIKE ? OR j.city LIKE ? OR j.serial LIKE ? OR j.phone LIKE ? OR j.email LIKE ?)");
    binds.push(like, like, like, like, like, like, like);
  }
  if (channel === "email" || channel === "sms") { where.push("m.channel = ?"); binds.push(channel); }
  if (status === "sent" || status === "failed") { where.push("m.status = ?"); binds.push(status); }
  const w = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  const total = await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM customer_messages m LEFT JOIN jobs j ON j.id = m.job_id${w}`).bind(...binds).first<{ n: number }>();
  const { results } = await c.env.DB.prepare(`${SELECT}${w} ORDER BY m.created_at DESC LIMIT 50 OFFSET ?`).bind(...binds, offset).all<Row>();
  return c.json({ messages: results.map(toMsg), total: total?.n ?? 0 });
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
      await logTest(c.env.DB, "email", to, m.text, c.get("user").id);
      return c.json({ ok: true, to });
    }
    const to = toE164(typeof b.to === "string" ? b.to : "");
    if (!to) return c.json({ error: "Enter a 10-digit cell number." }, 400);
    await sendSms(c.env, to, `(Test) ${m.sms}`, m.mediaUrl);
    await logTest(c.env.DB, "sms", to, m.sms, c.get("user").id);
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

// ---------- One email to every customer waiting in the pipeline (not on the schedule yet), e.g. "we're running behind" ----------

interface Waiting { id: string; customer_name: string; email: string }
/** Pipeline customers with an email (repos, attempted repos and INV hauls aren't customer jobs). One per email address. */
async function waitingCustomers(db: D1Database): Promise<{ list: Waiting[]; noEmail: number }> {
  const { results } = await db.prepare(
    `SELECT id, customer_name, email FROM jobs WHERE stage = 'pipeline' AND job_type NOT IN ('repo', 'attempted_repo', 'inv_haul')
     ORDER BY created_at, id`,
  ).all<Waiting>();
  const seen = new Set<string>();
  const list: Waiting[] = [];
  let noEmail = 0;
  for (const r of results) {
    const e = (r.email ?? "").trim().toLowerCase();
    if (!validEmail(e)) { noEmail++; continue; }
    if (seen.has(e)) continue;
    seen.add(e);
    list.push({ ...r, email: e });
  }
  return { list, noEmail };
}
const firstName = (n: string) => { const b = n.split("|")[0]!.trim(); const p = b.includes(",") ? b.split(",")[1]!.trim() : b; const f = p.split(/\s+/)[0] ?? ""; return f ? f[0]!.toUpperCase() + f.slice(1).toLowerCase() : ""; };

notifyRoutes.get("/bulk", async (c) => {
  const { list, noEmail } = await waitingCustomers(c.env.DB);
  return c.json({ ready: emailReady(c.env), recipients: list.map((r) => ({ id: r.id, name: r.customer_name.split("|")[0]!.trim(), email: r.email })), noEmail, officePhone: OFFICE_PHONE });
});

/**
 * Send the next batch (up to 20) of one bulk email. The page calls this until done. Each recipient gets it once per
 * bulkId, so a retried or repeated call never emails anyone twice. "{first}" in the text becomes the customer's first name.
 */
notifyRoutes.post("/bulk/send", async (c) => {
  if (!emailReady(c.env)) return c.json({ error: "Email isn't set up." }, 400);
  const b = await c.req.json().catch(() => ({}));
  const bulkId = typeof b.bulkId === "string" && /^[a-z0-9-]{8,60}$/i.test(b.bulkId) ? b.bulkId : "";
  const subject = typeof b.subject === "string" ? b.subject.trim().slice(0, 150) : "";
  const text = typeof b.text === "string" ? b.text.trim().slice(0, 5000) : "";
  if (!bulkId || !subject || !text) return c.json({ error: "Write a subject and a message." }, 400);
  const tag = `bulk:${bulkId}`;
  const { list } = await waitingCustomers(c.env.DB);
  const { results: done } = await c.env.DB.prepare("SELECT job_id FROM customer_messages WHERE detail = ?").bind(tag).all<{ job_id: string }>();
  const already = new Set(done.map((d) => d.job_id));
  const todo = list.filter((r) => !already.has(r.id)).slice(0, 20);
  let sent = 0, failed = 0;
  for (const r of todo) {
    const fn = firstName(r.customer_name);
    const body = text.replace(/\{first\}/g, fn || "there");
    try {
      await sendEmail(c.env, r.email, { subject, text: body });
      sent++;
      await c.env.DB.prepare("INSERT INTO customer_messages (id, job_id, channel, to_addr, status, detail, body, sent_by) VALUES (?, ?, 'email', ?, 'sent', ?, ?, ?)")
        .bind(newId(), r.id, r.email, tag, body, c.get("user").id).run();
    } catch (e) {
      failed++;
      await c.env.DB.prepare("INSERT INTO customer_messages (id, job_id, channel, to_addr, status, detail, body, sent_by) VALUES (?, ?, 'email', ?, 'failed', ?, ?, ?)")
        .bind(newId(), r.id, r.email, tag, `${e instanceof Error ? e.message : String(e)}`.slice(0, 300), c.get("user").id).run();
    }
  }
  const left = list.filter((r) => !already.has(r.id)).length - todo.length;
  return c.json({ sent, failed, left, total: list.length });
});
