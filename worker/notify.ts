// "We got your order" email + text to customers when a (non-repo) task comes in.
// Email: Cloudflare Email Sending (CUSTOMER_EMAIL binding; midsouthsheds.com must be onboarded for sending).
// Text: Twilio (secrets TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM set on the worker).
// Each is off until it's set up AND switched on in Customer messages.
import { baseCustomerName, notifiesCustomer } from "../shared/domain";
import { newId } from "./auth";
import type { Env } from "./env";

export const OFFICE_PHONE = "(256) 399-3562";
/** Sent from the mail. subdomain (onboarded for Email Sending); replies go to the main inbox. */
export const FROM_EMAIL = "info@mail.midsouthsheds.com";
export const REPLY_TO = "info@midsouthsheds.com";

export interface NotifyJob {
  id: string;
  customer_name: string;
  job_type: string;
  phone: string;
  email: string;
}

/** "WILLIAM TEMPLES | Moody" → "William"; "Temples, William" → "William". */
export function firstName(customerName: string): string {
  let n = baseCustomerName(customerName).trim();
  if (n.includes(",")) n = n.split(",")[1]!.trim();
  const w = n.split(/\s+/)[0] ?? "";
  if (!/^[a-z][a-z'.-]*$/i.test(w) || w.length < 2) return "";
  return w[0]!.toUpperCase() + w.slice(1).toLowerCase();
}

/** US phone → +1XXXXXXXXXX, or null if it isn't a usable 10-digit number. */
export function toE164(phone: string): string | null {
  const d = phone.replace(/\D/g, "");
  const ten = d.length === 11 && d.startsWith("1") ? d.slice(1) : d;
  if (ten.length !== 10 || /^[01]/.test(ten)) return null;
  return `+1${ten}`;
}

export const validEmail = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(e.trim());

/** The delivery information sheet (texted as a picture; its contents are written out in the email). */
export const SHEET_URL = "https://midsouthsheds.com/delivery-info.jpg";

export interface Message { subject: string; text: string; html: string; sms: string; mediaUrl: string | null }

const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Brett's words, as the office has been sending them by hand. */
function intro(jobType: string): string[] {
  if (jobType === "shop_build")
    return [
      "This is Brett from Mid South Hauling! We received an order for your custom shop build. Custom orders take about 4-6 weeks to be delivered.",
      "I will be contacting you when your building is complete to schedule delivery! I can be reached at (256) 399-3562 by call/text if you have any questions!",
      "Thank you for buying a Premier Portable Building.",
    ];
  if (jobType === "private_move")
    return [
      "This is Brett from Mid South Hauling! We received your request to move your building.",
      "I will be contacting you soon to schedule your move! I can be reached at (256) 399-3562 by call/text if you have any questions!",
      "Thank you for choosing Mid South Hauling.",
    ];
  return [
    "This is Brett from Mid South Hauling! We received an order to deliver your building.",
    "I will be contacting you soon to schedule delivery! I can be reached at (256) 399-3562 by call/text if you have any questions!",
    "Thank you for buying a Premier Portable Building.",
  ];
}

const DELIVERY_INFO = [
  "The Customer, or an authorized representative, must be present at the time of delivery or no attempt will be made.",
  "To move or relevel the building after the customer has signed the “happy sheet” will cost a minimum of $250 paid to Mid-South Hauling.",
  "Any amount due on your contract is to be paid to the delivery driver or dealer BEFORE signing the “happy sheet.”",
  "If you plan to have someone else sign for your building, please make sure they know exactly where the building is going. The placement of the building will be final unless a fee is paid.",
  "The customer is required to furnish all blocks for leveling the building (see chart below).",
];
const BLOCKS: [string, string][] = [["12’", "12"], ["16’", "15"], ["20’", "20"], ["24’", "26"], ["32’", "36"], ["40’", "40"]];
const BLOCK_NOTES = [
  "4” Cap blocks for smaller buildings (8, 10, 12 wide).",
  "Half Cap / half 8” blocks for larger buildings (14, 16 wide).",
  "4” Cap blocks AND 8” blocks for larger buildings or uneven ground.",
  "More blocks will be needed for higher placement or sloping/unlevel ground.",
];
const BLOCK_WARNING = "IMPORTANT: PLEASE HAVE THE REQUIRED NUMBER OF BLOCKS ON SITE WHEN WE BRING THE BUILDING TO YOU. LACK OF BLOCKS MAY RESULT IN AN UNLEVEL BUILDING, AND WE WILL NOT RELEVEL THE BUILDING WITHOUT THE CUSTOMER PAYING A FEE. ($250 Minimum)";
const SHOP_INFO = "Custom orders take about 4-6 weeks to be delivered. The dealer/delivery company will not receive an update until the building is complete. The first update can take up to 4 weeks. This means the dealer will not have any information for you on the status of your building until then.";
const RTO = [
  "RTO Company: Blue House Rentals",
  "Phone Number: (844) 292-3330",
  "Website: www.barnpayment.com",
  "Please note: the first payment is due 30 days after purchase. Please contact BHR to move the payment date, or any other concerns.",
  "To protect your privacy, the dealer/delivery company will not have access to your account number, or the exact payment due date.",
];

export function messageFor(job: Pick<NotifyJob, "customer_name" | "job_type">): Message {
  const first = firstName(job.customer_name);
  const hi = first ? `Hi ${first}!` : "Hi!";
  const lines = intro(job.job_type);
  const move = job.job_type === "private_move";
  const shop = job.job_type === "shop_build";
  const sms = [hi, lines[0], "I just sent you a picture with some important delivery information on it for you to read!", ...lines.slice(1), "Reply STOP to opt out."].join(" ");

  // Plain text email.
  const t: string[] = [hi, "", ...lines.flatMap((l) => [l, ""]), "Here is some important delivery information to read before your building arrives:", "",
    "MID-SOUTH HAULING", "Call Brett at (256) 399-3562 with questions regarding the delivery/setup of your building.", "", "DELIVERY INFORMATION",
    ...DELIVERY_INFO.map((l) => `• ${l}`), "", "BLOCKS NEEDED", ...BLOCKS.map(([len, n]) => `• ${len} length: ${n} blocks`), ...BLOCK_NOTES.map((l) => `• ${l}`), "", BLOCK_WARNING];
  if (!move) t.push("", "IMPORTANT INFORMATION FOR CUSTOMERS THAT ORDERED A CUSTOM SHOP BUILD", SHOP_INFO, "", "FOR QUESTIONS REGARDING PAYMENTS, PROCESSING, AND PAYOFF OF YOUR RENT TO OWN ACCOUNT", ...RTO);
  t.push("", "WE APPRECIATE YOUR BUSINESS!!!", "", "Mid South Hauling", "(256) 399-3562", "midsouthsheds.com");

  // HTML email.
  const P = (x: string) => `<p style="margin:0 0 12px">${x}</p>`;
  const H = (x: string) => `<h3 style="margin:22px 0 8px;font-size:15px;text-transform:uppercase;letter-spacing:.03em;color:#9b1c2e">${x}</h3>`;
  const UL = (xs: string[]) => `<ul style="margin:0 0 12px;padding-left:20px">${xs.map((x) => `<li style="margin:0 0 6px">${esc(x)}</li>`).join("")}</ul>`;
  const mark = (x: string) => `<div style="background:#fff59d;padding:10px 12px;border-radius:6px;font-weight:600;margin:0 0 12px">${esc(x)}</div>`;
  const table = `<table cellpadding="6" style="border-collapse:collapse;margin:0 0 12px;font-size:14px"><tr>${BLOCKS.map(([l]) => `<th style="border:1px solid #ccc;background:#f5f5f5">${l} length</th>`).join("")}</tr><tr>${BLOCKS.map(([, n]) => `<td style="border:1px solid #ccc;text-align:center">${n} blocks</td>`).join("")}</tr></table>`;
  let h = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#222;max-width:640px">`
    + P(`<b>${esc(hi)}</b>`) + lines.map((l) => P(esc(l))).join("")
    + `<div style="border-top:3px solid #9b1c2e;margin:20px 0 0;padding-top:6px"></div>`
    + `<h2 style="margin:8px 0 6px;font-size:20px;text-align:center;text-decoration:underline">Mid-South Hauling</h2>`
    + P(`<b>Call Brett at <a href="tel:+12563993562">(256) 399-3562</a></b> with questions regarding the delivery/setup of your building.`)
    + H("Delivery information") + UL(DELIVERY_INFO)
    + H("Blocks needed") + table + UL(BLOCK_NOTES) + mark(BLOCK_WARNING);
  if (!move) h += H("Important information for customers that ordered a custom shop build") + (shop ? mark(SHOP_INFO) : P(esc(SHOP_INFO)))
    + H("Questions about payments, processing, and payoff of your rent to own account")
    + UL(RTO.map((x) => x)).replace("www.barnpayment.com", `<a href="https://www.barnpayment.com">www.barnpayment.com</a>`);
  h += `<p style="margin:24px 0 12px;font-size:22px;font-weight:800;text-align:center">WE APPRECIATE YOUR BUSINESS!!!</p>`
    + `<p style="margin:0;color:#666;font-size:13px;text-align:center">Mid South Hauling · (256) 399-3562 · <a href="https://midsouthsheds.com">midsouthsheds.com</a></p></div>`;

  return {
    subject: move ? "Mid South Hauling: your building move" : shop ? "Mid South Hauling: your custom shop build" : "Mid South Hauling: your building delivery",
    text: t.join("\n"),
    html: h,
    sms,
    mediaUrl: move ? null : SHEET_URL,
  };
}

/** No texts or emails late at night: anything that comes in then waits for the morning run. */
export function quietHours(env: Env, now = new Date()): boolean {
  const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: env.TIMEZONE || "America/Chicago", hour: "numeric", hourCycle: "h23" }).format(now));
  return hour < 8 || hour >= 20;
}

export const emailReady = (env: Env) => !!env.CUSTOMER_EMAIL;
export const smsReady = (env: Env) => !!(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM);

export async function notifySettings(db: D1Database): Promise<{ email: boolean; sms: boolean }> {
  const { results } = await db.prepare("SELECT key, value FROM settings WHERE key IN ('notifyEmail', 'notifySms')").all<{ key: string; value: string }>();
  const v = (k: string) => results.find((r) => r.key === k)?.value === "1";
  return { email: v("notifyEmail"), sms: v("notifySms") };
}

export async function sendEmail(env: Env, to: string, m: { subject: string; text: string; html?: string }): Promise<void> {
  if (!env.CUSTOMER_EMAIL) throw new Error("Email sending isn't set up.");
  await env.CUSTOMER_EMAIL.send({ from: { email: FROM_EMAIL, name: "Mid South Hauling" }, to, replyTo: REPLY_TO, subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}) });
}

export async function sendSms(env: Env, to: string, body: string, mediaUrl: string | null = null): Promise<string> {
  if (!smsReady(env)) throw new Error("Texting isn't set up.");
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`, {
    method: "POST",
    headers: { Authorization: `Basic ${btoa(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`)}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ To: to, From: env.TWILIO_FROM!, Body: body, ...(mediaUrl ? { MediaUrl: mediaUrl } : {}) }),
  });
  const data = (await res.json().catch(() => ({}))) as { sid?: string; message?: string };
  if (!res.ok) throw new Error(data.message || `Twilio said ${res.status}`);
  return data.sid ?? "";
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

async function log(db: D1Database, jobId: string | null, channel: "email" | "sms", to: string, status: "sent" | "failed", detail: string, body: string, userId: string | null) {
  await db.prepare("INSERT INTO customer_messages (id, job_id, channel, to_addr, status, detail, body, sent_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(newId(), jobId, channel, to, status, detail, body, userId).run();
}

/**
 * Send the "we got your order" message for one job.
 * Automatic (no userId): only channels switched on, only once per channel per job.
 * By hand (userId set): any channel that's set up, even if it was sent before.
 */
export async function notifyJob(env: Env, jobId: string, userId: string | null = null): Promise<{ email: string; sms: string }> {
  const out = { email: "", sms: "" };
  const job = await env.DB.prepare("SELECT id, customer_name, job_type, phone, email FROM jobs WHERE id = ?").bind(jobId).first<NotifyJob>();
  if (!job || !notifiesCustomer(job.job_type)) return { email: "not a customer job", sms: "not a customer job" };
  const on = userId ? { email: true, sms: true } : await notifySettings(env.DB);
  const { results: prior } = await env.DB.prepare("SELECT channel, status FROM customer_messages WHERE job_id = ? AND detail NOT LIKE 'bulk:%'").bind(jobId).all<{ channel: string; status: string }>();
  // Automatic sends go once per channel, and stop trying after 3 failures.
  const sentBefore = (ch: string) => !userId && (prior.some((p) => p.channel === ch && p.status === "sent") || prior.filter((p) => p.channel === ch).length >= 3);
  const m = messageFor(job);

  if (!on.email) out.email = "off";
  else if (!emailReady(env)) out.email = "not set up";
  else if (!validEmail(job.email)) out.email = "no email";
  else if (sentBefore("email")) out.email = "already sent";
  else {
    try { await sendEmail(env, job.email.trim(), m); await log(env.DB, jobId, "email", job.email.trim(), "sent", "", m.text, userId); out.email = "sent"; }
    catch (e) { await log(env.DB, jobId, "email", job.email.trim(), "failed", errText(e), m.text, userId); out.email = `failed: ${errText(e)}`; }
  }

  const to = toE164(job.phone);
  if (!on.sms) out.sms = "off";
  else if (!smsReady(env)) out.sms = "not set up";
  else if (!to) out.sms = "no cell number";
  else if (sentBefore("sms")) out.sms = "already sent";
  else {
    try { const sid = await sendSms(env, to, m.sms, m.mediaUrl); await log(env.DB, jobId, "sms", to, "sent", sid, m.sms, userId); out.sms = "sent"; }
    catch (e) { await log(env.DB, jobId, "sms", to, "failed", errText(e), m.sms, userId); out.sms = `failed: ${errText(e)}`; }
  }
  return out;
}

/** Fire-and-forget after a request: notify each new job without holding up the response. */
export function notifyLater(env: Env, ctx: { waitUntil(p: Promise<unknown>): void } | undefined, jobIds: string[]) {
  if (!jobIds.length) return;
  const run = (async () => {
    const on = await notifySettings(env.DB);
    if (!(on.email && emailReady(env)) && !(on.sms && smsReady(env))) return;
    if (quietHours(env)) return; // the 8 AM run picks these up
    for (const id of jobIds) await notifyJob(env, id).catch((e) => console.error("notify", id, e));
  })();
  if (ctx) ctx.waitUntil(run); else run.catch(() => {});
}

/**
 * Every morning (and as a safety net): message customers whose task came in during the last week but who haven't
 * heard from us yet: overnight imports, sends that failed, or jobs that got a phone or email filled in later.
 */
export async function catchUpNotify(env: Env): Promise<number> {
  const on = await notifySettings(env.DB);
  if (!(on.email && emailReady(env)) && !(on.sms && smsReady(env))) return 0;
  const { results } = await env.DB.prepare(
    `SELECT id FROM jobs WHERE created_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')
       AND created_at >= COALESCE((SELECT value FROM settings WHERE key = 'notifyStart'), '9999') AND stage IN ('pipeline', 'scheduled')
       AND job_type NOT IN ('repo', 'attempted_repo', 'inv_haul') AND (phone != '' OR email != '')`,
  ).all<{ id: string }>();
  let n = 0;
  for (const r of results) {
    const out = await notifyJob(env, r.id).catch(() => ({ email: "", sms: "" }));
    if (out.email === "sent" || out.sms === "sent") n += 1;
  }
  return n;
}
