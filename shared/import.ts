// Bulk import of jobs read from NetSuite (by Claude in Chrome, or pasted by hand).
import { JOB_TYPES, isShopBuildLot, type JobType } from "./domain";
import { isMoodyLot } from "./photo-read";

export interface ImportRow {
  customerName: string;
  address: string;
  city: string;
  phone: string;
  /** Customer email, for the "we got your order" message. */
  email: string;
  serial: string;
  balanceCents: number | null;
  jobType: JobType;
  /** The lot the building is at / coming from (not used for repos). */
  lot: string;
  /** Repos: other possible addresses from a TLO search, one per line. */
  tlo: string;
  notes: string;
  /** Repair jobs stay in NetSuite; the site never imports them. */
  isRepair?: boolean;
  /** From NetSuite's "Not Started" list: almost always shop builds still at the shop. */
  notStarted?: boolean;
}

/** A repair job (not a haul): "Repair", "Repairs", "Warranty repair", etc. in the type, name or notes. */
export const looksLikeRepair = (...texts: unknown[]) => texts.some((t) => typeof t === "string" && /\brepairs?\b/i.test(t));

export interface ParsedImport {
  rows: ImportRow[];
  /** Lines/entries that couldn't be used, with the reason. */
  bad: { entry: string; reason: string }[];
}

const TYPE_WORDS: [RegExp, JobType][] = [
  [/attempt/i, "attempted_repo"],
  [/repo|reposs/i, "repo"],
  [/shop/i, "shop_build"],
  [/\binv\b|inventory/i, "inv_haul"],
  [/private/i, "private_move"],
  [/used|customer purchase|resale/i, "used"],
  [/new|delivery|off.?lot|order/i, "new"],
];

/** Did the type text say anything we recognise? (parseJobType falls back to New when it didn't.) */
export const jobTypeKnown = (v: unknown) =>
  typeof v === "string" && ((JOB_TYPES as readonly string[]).includes(v.trim().toLowerCase().replace(/[\s-]+/g, "_")) || TYPE_WORDS.some(([re]) => re.test(v)));

export function parseJobType(v: unknown): JobType {
  if (typeof v === "string") {
    const t = v.trim().toLowerCase().replace(/[\s-]+/g, "_");
    if ((JOB_TYPES as readonly string[]).includes(t)) return t as JobType;
    for (const [re, type] of TYPE_WORDS) if (re.test(v)) return type;
  }
  return "new";
}

function parseMoney(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? Math.round(v * 100) : null;
  const s = String(v).trim();
  if (/^(ndb|none|paid|n\/a|-)$/i.test(s)) return 0;
  const n = Number(s.replace(/[$,\s]/g, ""));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

const pick = (o: Record<string, unknown>, ...keys: string[]): string => {
  for (const k of Object.keys(o)) {
    const norm = k.toLowerCase().replace(/[^a-z]/g, "");
    if (keys.includes(norm)) {
      const v = o[k];
      if (v !== null && v !== undefined) return String(v).trim();
    }
  }
  return "";
};

function fromObject(o: Record<string, unknown>): ImportRow {
  const balanceRaw = Object.entries(o).find(([k]) => /balance|due|owe/i.test(k))?.[1];
  const typeText = pick(o, "jobtype", "type");
  const notStarted = /not\s*started/i.test(pick(o, "status", "netsuitestatus", "taskstatus", "list"));
  return {
    notStarted,
    customerName: pick(o, "customername", "customer", "name"),
    address: pick(o, "address", "deliveryaddress", "street"),
    city: pick(o, "city", "town"),
    phone: pick(o, "phone", "phonenumber", "tel", "mobile", "cell"),
    email: pick(o, "email", "emailaddress", "customeremail", "mail"),
    serial: pick(o, "serial", "serialnumber", "buildinginventorynumber", "inventorynumber", "sn").toUpperCase(),
    balanceCents: parseMoney(balanceRaw),
    // Not Started tasks are almost always shop builds: use that when the type doesn't say otherwise.
    jobType: notStarted && !jobTypeKnown(typeText) ? "shop_build" : parseJobType(typeText),
    lot: pick(o, "lot", "lotname", "saleslot", "location", "fromlot"),
    tlo: tloText(Object.entries(o).find(([k]) => /tlo|otheraddress|alternateaddress|altaddress/i.test(k.replace(/[^a-z]/gi, "")))?.[1]),
    notes: pick(o, "notes", "note", "comments", "memo"),
    isRepair: looksLikeRepair(pick(o, "jobtype", "type"), pick(o, "customername", "customer", "name")),
  };
}

const IS_REPO = (t: JobType) => t === "repo" || t === "attempted_repo";

function tloText(v: unknown): string {
  if (Array.isArray(v)) return v.map((x) => String(x).trim()).filter(Boolean).join("\n");
  return typeof v === "string" ? v.trim() : "";
}

/** Non-repo jobs are named "Customer | Lot" so the lot shows everywhere the name does. */
export function withLot(r: ImportRow): ImportRow {
  // Mize, South Fulton and Toccoa GA are shop-build lots.
  if (!IS_REPO(r.jobType) && isShopBuildLot(r.lot || (r.customerName.split("|")[1] ?? ""))) r = { ...r, jobType: "shop_build" };
  if (IS_REPO(r.jobType) || !r.lot.trim() || r.customerName.includes("|")) return r;
  return { ...r, customerName: `${r.customerName.trim()} | ${r.lot.trim()}` };
}

/** A New building from the Moody lot pays the Moody rate. */
export const importMoody = (r: ImportRow) => r.jobType === "new" && isMoodyLot(r.lot || (r.customerName.split("|")[1] ?? ""));

/**
 * Accepts a JSON list of objects (what Claude in Chrome pastes), or one job per line separated by | or tabs:
 * Name | Address | City | Phone | Serial | Balance | Type | Lot
 */
export function parseImport(text: string): ParsedImport {
  const rows: ImportRow[] = [];
  const bad: ParsedImport["bad"] = [];
  const t = text.trim();
  if (!t) return { rows, bad };

  const jsonStart = t.search(/[[{]/);
  if (jsonStart !== -1 && (t.startsWith("[") || t.startsWith("{") || t.includes("```"))) {
    const body = t.slice(jsonStart, Math.max(t.lastIndexOf("]"), t.lastIndexOf("}")) + 1);
    try {
      const data = JSON.parse(body);
      const list: unknown[] = Array.isArray(data) ? data : Array.isArray(data?.jobs) ? data.jobs : [data];
      for (const item of list) {
        if (!item || typeof item !== "object") { bad.push({ entry: JSON.stringify(item), reason: "Not a job" }); continue; }
        const row = fromObject(item as Record<string, unknown>);
        if (!row.customerName) bad.push({ entry: JSON.stringify(item).slice(0, 120), reason: "No customer name" });
        else rows.push(withLot(row));
      }
      return { rows, bad };
    } catch {
      // fall through to line format
    }
  }

  for (const line of t.split(/\r?\n/)) {
    const l = line.trim();
    if (!l || /^name\s*[|\t]/i.test(l) || l.startsWith("#")) continue;
    const parts = l.split(/\s*[|\t]\s*/);
    if (parts.length < 2 || !parts[0]) { bad.push({ entry: l, reason: "Expected: Name | Address | City | Phone | Serial | Balance | Type" }); continue; }
    rows.push(withLot({
      customerName: parts[0]!,
      address: parts[1] ?? "",
      city: parts[2] ?? "",
      phone: parts[3] ?? "",
      email: (parts[9] ?? "").includes("@") ? parts[9]! : "",
      serial: (parts[4] ?? "").toUpperCase(),
      balanceCents: parseMoney(parts[5]),
      jobType: parseJobType(parts[6]),
      isRepair: looksLikeRepair(parts[6], parts[0]),
      lot: parts[7] ?? "",
      tlo: "",
      notes: parts[8] ?? "",
    }));
  }
  return { rows, bad };
}

export const normSerialKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
export const nameKey = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

export function importInstructions(siteUrl: string): string {
  return `Please import my In Progress and Not Started jobs from NetSuite into my hauling site.

0. FIRST open ${siteUrl}/api/import/known (I'm signed in). It lists the jobs ALREADY ON THE SITE by serial and name.
   For any NetSuite job on that list, DON'T open its record or paperwork: just include it with status, customerName,
   serial, balance and jobType read straight from NetSuite's list. Only open the record and paperwork (step 2 below) for
   jobs that are NOT on that list, and for the few the page lists as "still missing info".
1. In my NetSuite tab (Employee Center), open the jobs list. Do not change, submit or delete anything in NetSuite. Only read.
2. Go through the WHOLE "In Progress" list, every page, AND the WHOLE "Not Started" list, every page. Jobs you leave out
   get flagged on the site as "not in NetSuite".
   Not Started jobs are almost always shop builds still being built. IGNORE every INV / inventory haul in the Not Started
   list: leave it out completely. Other Not Started jobs go in the list like any other job, with status "Not Started".
   For EVERY job you include, collect:
   - status: "In Progress" or "Not Started" (which list it came from)
   - customerName
   - address: the FULL street address for the job (delivery address; for a repo, the customer's address), including
     state and ZIP if shown, e.g. "670 Park Ave, Moody, AL 35004". This is required. Never leave the address blank when it
     exists anywhere on the job. Where to look, in this order:
       a. the In Progress list itself;
       b. the job's record (address / ship-to / customer fields);
       c. THE PAPERWORK attached to the job: open the job's attached files or documents (the contract / sales order,
          the work order or delivery ticket, and for repos the rent-to-own agreement) and read the address printed on it:
          the delivery / ship-to / "site" address for a sale, the customer's (lessee's) home address for a repo.
          Open each PDF and read it; take a screenshot of it if you can't select the text. Use the full address as printed.
     If the paperwork shows more than one address, use the delivery/site address; put the others in tloAddresses for repos.
   - city
   - phone (the customer's cell number if there's more than one)
   - email: the customer's email address. IMPORTANT: the site emails each customer their delivery information as soon
     as their job is imported, so look for it on every job except repos. Check, in this order: the In Progress list, the
     job's record, the customer's record (open the customer's name), and the attached paperwork (contract / sales order).
     Copy it exactly as written. If there truly is no email anywhere, leave it blank. Never guess or make one up.
   - serial (the Building Inventory Number, like ULB-305353-1016-092126)
   - balance (balance due in dollars; 0 if none)
   - jobType (one of: New, Used, Shop Build, INV Haul, Repo, Attempted Repo; use New if you can't tell)
   SKIP REPAIR JOBS ENTIRELY: if a job is a repair (repair, warranty repair, service call, fixing a building rather than
   hauling it), leave it in NetSuite and do NOT include it in the list at all.
   - lot (the lot THIS building is at or coming from, e.g. Moody or Henagar; leave blank for repos). Read it from THIS
     job's own record or paperwork only. NEVER copy the lot from another job, even the same customer's other building,
     and never guess from the customer's town. If this job doesn't say which lot, leave lot blank.
   - tloAddresses (repos only): every other possible address for the customer from a TLO search or in the job's
     notes, as a list like ["12 Oak St, Fort Payne, AL", "4 Pine Rd, Rainsville, AL"]. Leave it out if there are none.
   Put only the customer's name in customerName. The site adds the lot to the name itself.
   ONE ENTRY PER BUILDING. A customer who ordered two buildings gets two entries, each with its own serial, its own lot,
   its own address and its own balance, all read from that building's own order. Customers often order buildings from
   different lots, so check the lot separately for each one. Don't assume anything: if you can't read a field for a
   building, leave it blank rather than filling it from a similar job.
   (Jobs already on the site, from step 0: skip all of the lookups above, just the list row.)
   If the list doesn't show something, open that job's record and its attached paperwork to find it (phone, email and
   serial are usually on the contract too). If it truly isn't there, leave it blank.
3. Open ${siteUrl}/import (I'm already signed in), paste everything into the big box as a JSON list, for example:
   [{"status":"In Progress","customerName":"William Temples","address":"670 Park Ave, Moody, AL 35004","city":"Moody","phone":"(205) 555-0100","email":"wtemples@example.com","serial":"ULB-305353-1016-092126","balance":0,"jobType":"New","lot":"Moody"},
    {"status":"Not Started","customerName":"Dana Hill","address":"18 Ridge Rd, Gadsden, AL 35901","city":"Gadsden","phone":"(256) 555-0177","serial":"ULBC-412233-1224-110126","balance":0,"jobType":"Shop Build","lot":"South Fulton"},
    {"status":"In Progress","customerName":"Rex Owens","address":"77 Pine Hollow Ln, Decatur, AL 35603","city":"Decatur","phone":"(256) 555-0142","serial":"UCC-34543-1232-090356","balance":940,"jobType":"Repo","tloAddresses":["12 Oak St, Hartselle, AL 35640"]}]
4. Click "Preview", then click the blue Add / Fill in button. New jobs are added; jobs already on the site only get missing
   details filled in (address, phone, email, TLO addresses, balance). Not Started shop builds go to the Shop builds tab, not the pipeline.
5. Tell me how many jobs were added or filled in, how many have an email, list any you couldn't read, and list any jobs the page says are
   "On the site but not in NetSuite".`;
}
