// NetSuite "task assigned to you" emails, forwarded to tasks@midsouthsheds.com, become placeholder jobs in the pipeline
// right away. The email only has the task type, task number, sales order and customer name; the next NetSuite import
// (Claude in Chrome) fills in the address, phone, serial and balance.
import PostalMime from "postal-mime";
import { newId } from "./auth";
import type { Env } from "./env";
import type { JobType } from "../shared/domain";

export interface TaskEmail {
  taskId: string;
  task: string;
  status: string;
  salesOrder: string;
  assignedBy: string;
  customerName: string;
  jobType: JobType | null; // null: not a hauling job (repair, INV haul…), ignore it
}

const titleCase = (s: string) => s.toLowerCase().replace(/\b([a-z])/g, (m) => m.toUpperCase()).replace(/\bMc([a-z])/g, (_, c: string) => `Mc${c.toUpperCase()}`);

/** What kind of job a NetSuite task name means. */
export function jobTypeForTask(task: string): JobType | null {
  const t = task.toUpperCase();
  if (/REPAIR|WARRANTY|SERVICE/.test(t)) return null;
  if (/\bINV\b|INVENTORY/.test(t)) return null; // INV hauls go straight on the calendar by hand
  if (/ATTEMPT/.test(t)) return "attempted_repo";
  if (/REPO/.test(t)) return "repo";
  if (/SHOP/.test(t)) return "shop_build";
  if (/USED/.test(t)) return "used";
  return "new";
}

/** Read a task email's text. Returns null when it isn't a NetSuite task assignment. */
export function parseTaskEmail(text: string): TaskEmail | null {
  if (!/has been assigned to you/i.test(text)) return null;
  const taskId = text.match(/task\.nl\?id=(\d+)/i)?.[1];
  if (!taskId) return null;
  const field = (name: string) => text.match(new RegExp(`${name}:[ \\t]*([^\\n\\r]*)`, "i"))?.[1]?.trim() ?? "";
  const task = field("Task").replace(/[–—]/g, "--");
  // The contact line looks like "21809:79442 FULLER, TYRIQ" (last, first).
  const after = text.split(/Associated companies, contacts:/i)[1] ?? "";
  const contact = after.split(/\r?\n/).map((l) => l.trim()).find((l) => /^[\d:]+\s+\S/.test(l)) ?? "";
  const name = contact.replace(/^[\d:]+\s+/, "");
  const [last, first] = name.split(",").map((s) => s.trim());
  const customerName = first ? titleCase(`${first} ${last}`) : titleCase(last ?? "");
  if (!customerName) return null;
  return {
    taskId, task, status: field("Status"), salesOrder: field("Opportunity").replace(/^Sales Order\s*/i, ""),
    assignedBy: text.match(/assigned to you by (.+?) in /i)?.[1]?.trim() ?? "", customerName, jobType: jobTypeForTask(task),
  };
}

const htmlToText = (html: string) => html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|tr|li|h\d)>/gi, "\n").replace(/<[^>]+>/g, "")
  .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"');

/** Email handler: add the placeholder job (once per NetSuite task). */
export async function handleTaskEmail(message: ForwardableEmailMessage, env: Env): Promise<void> {
  const mail = await PostalMime.parse(message.raw);
  const text = `${mail.text ?? ""}\n${mail.html ? htmlToText(mail.html) : ""}`;
  const t = parseTaskEmail(text);
  if (!t) { console.log("task email: not a NetSuite task assignment", mail.subject); return; }
  if (!t.jobType) { console.log(`task email: skipped ${t.task} (#${t.taskId})`); return; }
  const dupe = await env.DB.prepare("SELECT id FROM jobs WHERE netsuite_task_id = ?").bind(t.taskId).first();
  if (dupe) return;
  const id = newId();
  const max = await env.DB.prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM jobs WHERE stage = 'pipeline'").first<{ m: number }>();
  const notes = [`NetSuite task #${t.taskId}: ${t.task}`, t.salesOrder && `Sales order ${t.salesOrder}`, t.assignedBy && `from ${t.assignedBy}`,
    "Waiting on the NetSuite import for address, phone and serial."].filter(Boolean).join(" · ");
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO jobs (id, customer_name, job_type, office_notes, sort_order, source, netsuite_task_id, shop_hold) VALUES (?, ?, ?, ?, ?, 'email', ?, ?)`,
    ).bind(id, t.customerName.slice(0, 160), t.jobType, notes.slice(0, 2000), (max?.m ?? 0) + 1, t.taskId, t.jobType === "shop_build" ? 1 : 0),
    env.DB.prepare("INSERT INTO job_events (id, job_id, user_id, kind, detail) VALUES (?, ?, NULL, 'created', ?)")
      .bind(newId(), id, `Added from NetSuite task email #${t.taskId} (${t.task})`),
  ]);
  console.log(`task email: added ${t.customerName} (#${t.taskId})`);
}
