// What the AI reads off a job's photos, and how that is checked against the job.
import { z } from "zod";
import { JOB_TYPE_LABELS, type JobType } from "./domain";
import { namesMatch, parseSerial } from "./pricing";

export const PhotoReadSchema = z.object({
  happySheetFound: z.boolean().describe("A signed customer acceptance sheet ('happy sheet') is in the photos."),
  serialOnHappySheet: z.string().nullable().describe("The 'Building Inventory Number' written on the happy sheet, exactly as written, e.g. ULBC-266321-1024-060323."),
  serialOnBuilding: z.string().nullable().describe("A serial number on the building itself: a serial plate or one written on the framing. Null if none is visible."),
  customerName: z.string().nullable().describe("The customer name written on the happy sheet's name line."),
  topLineRaw: z.string().nullable().describe("The handwritten note across the top of the happy sheet, exactly as written, e.g. 'Henagar - Rory - used - 10miles'."),
  topLineLot: z.string().nullable().describe("First part of the top note: the lot the building came from, e.g. Henagar or Moody."),
  topLineJobType: z.enum(["new", "used", "shop_build", "inv_haul", "repo", "attempted_repo", "private_move"]).nullable().describe("Job type written in the top note, if any."),
  topLineMiles: z.number().nullable().describe("Miles written in the top note, if any."),
  balanceDueOnSheet: z.string().nullable().describe("What is written in 'Balance Due Today', as written (e.g. '$3085.43' or 'NDB')."),
  noBalanceDue: z.boolean().nullable().describe("True if the sheet says no balance is due (NDB, none, $0, paid)."),
  paymentTypeOnSheet: z.enum(["cash", "check", "card"]).nullable().describe("Payment type marked on the sheet, if any. Credit = card."),
  sheetDate: z.string().nullable().describe("Date written on the happy sheet, as written."),
  customerSigned: z.boolean().nullable().describe("The customer signature line is signed."),
  driverName: z.string().nullable().describe("Driver name written at the bottom of the happy sheet."),
  repairsOrComments: z.string().nullable().describe("Anything written in the repairs/comments box."),
  unclear: z.string().describe("Short note on anything hard to read or uncertain. Empty string if all clear."),
});
export type PhotoRead = z.infer<typeof PhotoReadSchema>;

export type PhotoReadStatus = "none" | "reading" | "done" | "error" | "unavailable";

export interface PhotoReadState {
  status: PhotoReadStatus;
  result: PhotoRead | null;
  error: string | null;
  readAt: string | null;
}

export const PHOTO_READ_SYSTEM = `You read photos from a shed-hauling company's completed jobs. Drivers photograph:
- the "happy sheet": a Premier Portable Buildings form the customer signs. It has a "Building Inventory Number" (the serial, like ULBC-266321-1024-060323), the customer name line, signature, date, balance due, and the driver's name. Drivers usually handwrite a note across the top in the form "LOT - CUSTOMER LAST NAME - TYPE - MILES", e.g. "Moody - Temples - New - 114" or "Henagar - Rory - used - 10miles". The miles may be a bare number. TYPE is one of new, used, shop build, inv haul (inventory haul), repo, attempted repo, private move. In "Balance Due Today", "NDB" means no balance due.
- the serial plate inside the building, or the serial written in pencil on the framing when the plate is missing.
- the building itself.
Copy serial numbers and names exactly as written, character for character. Do not guess: use null when something isn't visible, and say what was hard to read in "unclear". Ignore payment details.`;

const normSerial = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
/**
 * Serials match if they're the same ignoring dashes/spaces, or if all the numbers match: the style letters at the
 * start are what gets cropped out of photos or abbreviated in pencil on the framing (ULBC vs "LB").
 */
export function serialsMatch(a: string, b: string): boolean {
  const x = normSerial(a), y = normSerial(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const dx = x.replace(/\D/g, ""), dy = y.replace(/\D/g, "");
  return dx.length >= 12 && dx === dy;
}

/**
 * A cropped or half-legible serial ("05397-1232-71923") that fits a full one ("UCLC-205397-1232-071923-RAR"):
 * every run of 3+ digits that could be read appears in the full serial's digits, and at least 8 digits were read.
 */
export function serialPartlyFits(partial: string, full: string): boolean {
  const groups = partial.match(/\d{3,}/g) ?? [];
  const digits = full.replace(/\D/g, "");
  const readCount = groups.join("").length;
  return digits.length >= 10 && readCount >= 8 && groups.every((g) => digits.includes(g));
}

export interface PhotoCheck {
  ok: boolean;
  text: string;
}

/** Compares what the AI read with the job and the driver's answers. */
/** Job types that never have a signed happy sheet. */
export const NO_HAPPY_SHEET: ReadonlySet<JobType> = new Set<JobType>(["repo", "attempted_repo", "delivery_attempt"]);

export function checkPhotoRead(
  read: PhotoRead,
  job: { customerName: string; serial: string; jobType: JobType; miles: number | null; collectCents?: number | null; collectedCents?: number | null },
): PhotoCheck[] {
  const out: PhotoCheck[] = [];
  // Repos, attempted repos and delivery attempts have no happy sheet: check the building's serial only.
  const sheetExpected = !NO_HAPPY_SHEET.has(job.jobType);
  if (!read.happySheetFound && sheetExpected) out.push({ ok: false, text: "No happy sheet found in the photos." });

  const sheetSerial = read.serialOnHappySheet?.trim() || "";
  const buildingSerial = read.serialOnBuilding?.trim() || "";
  if (sheetSerial && job.serial) {
    out.push(serialsMatch(sheetSerial, job.serial)
      ? { ok: true, text: `Happy sheet serial ${sheetSerial} matches the job.` }
      : { ok: false, text: `Happy sheet serial ${sheetSerial} doesn't match the job's ${job.serial}.` });
  }
  if (buildingSerial) {
    const against = sheetSerial || job.serial;
    if (against) {
      out.push(serialsMatch(buildingSerial, against)
        ? { ok: true, text: `Serial on the building (${buildingSerial}) matches ${sheetSerial ? "the happy sheet" : "the job"}.` }
        : serialPartlyFits(buildingSerial, job.serial || against)
          // Partly legible but consistent: not a mismatch. Pricing falls back to the contract serial.
          ? { ok: false, text: `Serial on the building is only partly readable (${buildingSerial}). What's readable fits, so it's priced from the contract serial ${job.serial || against}.` }
          : { ok: false, text: `Serial on the building reads ${buildingSerial}, which doesn't match ${against}.` });
    }
  } else if (read.happySheetFound && sheetExpected) {
    out.push({ ok: false, text: "No serial plate or written serial visible on the building. Checked against the happy sheet only." });
  }
  if (!sheetSerial && !buildingSerial) out.push({ ok: false, text: "Couldn't read a serial number in any photo." });

  if (read.customerName) {
    out.push(namesMatch(read.customerName, job.customerName) || lastNamesMatch(read.customerName, job.customerName)
      ? { ok: true, text: `Happy sheet name “${read.customerName}” matches.` }
      : { ok: false, text: `Happy sheet name reads “${read.customerName}”; job is for “${job.customerName}”.` });
  }
  if (read.customerSigned === false) out.push({ ok: false, text: "Customer signature looks missing." });
  if (read.topLineJobType && read.topLineJobType !== job.jobType) {
    out.push({ ok: false, text: `Top of the sheet says ${JOB_TYPE_LABELS[read.topLineJobType]}, but the job is marked ${JOB_TYPE_LABELS[job.jobType]}.` });
  }
  if (read.topLineMiles !== null && job.miles !== null && Math.abs(read.topLineMiles - job.miles) > 1) {
    out.push({ ok: false, text: `Top of the sheet says ${read.topLineMiles} miles; driver entered ${job.miles}.` });
  }
  if (job.collectCents && read.noBalanceDue) {
    out.push({ ok: false, text: `Sheet says no balance due, but NetSuite shows $${(job.collectCents / 100).toFixed(2)} due.` });
  }
  const sheetAmt = read.balanceDueOnSheet ? Number(read.balanceDueOnSheet.replace(/[^\d.]/g, "")) : NaN;
  if (job.collectCents && Number.isFinite(sheetAmt) && sheetAmt > 0 && Math.abs(Math.round(sheetAmt * 100) - job.collectCents) > 100) {
    out.push({ ok: false, text: `Sheet shows $${sheetAmt.toFixed(2)} due; NetSuite shows $${(job.collectCents / 100).toFixed(2)}.` });
  }
  if (read.repairsOrComments?.trim()) out.push({ ok: false, text: `Repairs/comments on the sheet: “${read.repairsOrComments.trim()}”` });
  if (read.unclear.trim()) out.push({ ok: false, text: `Hard to read: ${read.unclear.trim()}` });
  return out;
}

function lastNamesMatch(a: string, b: string): boolean {
  const last = (s: string) => s.toLowerCase().replace(/[^a-z\s]/g, " ").trim().split(/\s+/).pop() ?? "";
  return !!last(a) && last(a) === last(b);
}

export const isMoodyLot = (lot: string | null | undefined) => !!lot && /\bmood(y|ie)\b/i.test(lot);

/** The serial to price from: the job's, or the happy sheet's if the job has none. */
/**
 * The serial the expense is priced by: the job's own serial when it reads as a size, otherwise the serial plate on the
 * building, and only then the driver's handwriting on the happy sheet.
 */
export function pricingSerial(jobSerial: string, read: PhotoRead | null): { serial: string; fromPhoto: boolean } {
  if (jobSerial.trim() && parseSerial(jobSerial)) return { serial: jobSerial, fromPhoto: false };
  // A plate read whole starts with the "U" (or "J") prefix; one with the start cut off would read as the wrong style.
  const plate = read?.serialOnBuilding ?? "";
  const plateWhole = /^[UJ][A-Z]+-/i.test(plate.trim());
  for (const s of plateWhole ? [plate, read?.serialOnHappySheet] : [read?.serialOnHappySheet, plate]) {
    if (s && parseSerial(s)) return { serial: s, fromPhoto: true };
  }
  return { serial: jobSerial, fromPhoto: false };
}
