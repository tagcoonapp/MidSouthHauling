// Expense rules. Pure functions so they can be unit-tested and shown to the scheduler line by line.
import type { JobType } from "./domain";

export interface SerialInfo {
  style: string;
  width: number;
  length: number;
}

/**
 * Serial pattern: one prefix letter, the style letters, then groups. The third group is width+length.
 * UCC-34543-1232-090356 -> style CC, 12x32. (3-digit size groups like 812 mean 8x12.)
 */
/** Style codes that mean the same building as another code on the price sheet: UCLC is priced like ULBC, UPG like G, UPLG like LG, UPCS like CS (same price as GS). */
export const STYLE_ALIASES: Record<string, string> = { CLC: "LBC", PG: "G", PLG: "LG", PCS: "CS" };

export function parseSerial(serial: string): SerialInfo | null {
  // PREFIX+STYLE - number (may end in a letter, e.g. 239437E) - SIZE - date, then optional suffixes like -RAR, -RRR, -PCRR.
  const m = serial.trim().toUpperCase().replace(/\s+/g, "").match(/^[A-Z]([A-Z]+)-\d+[A-Z]?-(\d{3,4})-\d+(?:-[A-Z0-9]+)*$/);
  if (!m) return null;
  const size = m[2]!;
  const width = Number(size.length === 4 ? size.slice(0, 2) : size.slice(0, 1));
  const length = Number(size.length === 4 ? size.slice(2) : size.slice(1));
  if (!width || !length) return null;
  return { style: STYLE_ALIASES[m[1]!] ?? m[1]!, width, length };
}

export const sizeLabel = (s: { style: string; width: number; length: number }) => `${s.style} ${s.width}x${s.length}`;

export interface PriceRow {
  style: string;
  width: number;
  length: number;
  priceCents: number;
}

/**
 * Repo pay by building width and miles: the first tier for that width whose upToMiles covers the trip
 * (upToMiles null = "and up"). A tier pays either a flat amount or a percentage of the list price (+ escort fees).
 */
export interface RepoRate {
  width: number;
  upToMiles: number | null;
  amountCents: number | null;
  pct: number | null;
}

/** "Repo (Used) Buildings – Standard", Repossession Pickups schedule. */
export const DEFAULT_REPO_RATES: RepoRate[] = [8, 10, 12, 14, 16].flatMap((width) =>
  ([50, 100, 150] as const).map((upToMiles, i) => {
    if (width >= 14) return { width, upToMiles, amountCents: null, pct: [5, 6, 7][i]! };
    const flat = width === 12 ? [35000, 40000, 52500] : [30000, 35000, 42500];
    return { width, upToMiles, amountCents: flat[i]!, pct: null };
  }),
);

export interface PricingSettings {
  fuelChargeOn: boolean;
  fuelChargeCents: number;
  attemptedRepoCents: number;
  /** Attempted repo where the customer paid the full balance to keep the building. */
  attemptedRepoPaidCents: number;
  /** Delivery attempt (couldn't deliver the building). */
  deliveryAttemptCents: number;
}

export const DEFAULT_SETTINGS: PricingSettings = { fuelChargeOn: true, fuelChargeCents: 5000, attemptedRepoCents: 5000, attemptedRepoPaidCents: 10000, deliveryAttemptCents: 5000 };

export const PERCENT_RULES = {
  new: 5,
  newMoody: 10,
  used: 5,
  shopBuildBase: 10,
  shopBuildStepMiles: 50,
  /** INV HAUL: 5% for 0–50 mi, 6% for 50–100, 7% for 100–150; nothing set past 150. */
  invHaulTiers: [[50, 5], [100, 6], [150, 7]] as const,
} as const;

/** INV HAUL percent for these miles, or null past the last tier (scheduler types an amount). */
export function invHaulPercent(miles: number): number | null {
  for (const [upTo, pct] of PERCENT_RULES.invHaulTiers) if (miles <= upTo) return pct;
  return null;
}

/** 0–50 mi = 10%, 50.01–100 = 11%, 100.01–150 = 12% … (exactly 50 stays in the lower tier). */
export function shopBuildPercent(miles: number): number {
  if (miles <= 0) return PERCENT_RULES.shopBuildBase;
  return PERCENT_RULES.shopBuildBase + Math.max(0, Math.ceil(miles / PERCENT_RULES.shopBuildStepMiles) - 1);
}

export function repoRateFor(width: number, miles: number, rates: RepoRate[]): RepoRate | null {
  const sorted = rates.filter((r) => r.width === width).sort((a, b) => (a.upToMiles ?? Infinity) - (b.upToMiles ?? Infinity));
  return sorted.find((r) => r.upToMiles === null || miles <= r.upToMiles) ?? null;
}

export const repoRateLabel = (r: RepoRate) => (r.pct !== null ? `${r.pct}% + escort` : `$${((r.amountCents ?? 0) / 100).toFixed(0)}`);

export interface ExpenseInput {
  jobType: JobType;
  customerName: string;
  serial: string;
  miles: number | null;
  moody: boolean;
  lotTakenTo: string;
  /** Escort fees on a 14'/16' wide repo, entered by the scheduler. */
  escortCents?: number | null;
  /** Attempted repo: customer paid the full balance to keep the building. */
  keptPaidInFull?: boolean | null;
  /** Repo only: the day the building was repossessed (YYYY-MM-DD), printed in the memo for NetSuite. */
  repoDate?: string | null;
}

/** "REPO'D 12/10/2026" from "2026-12-10", or "" when there's no date. */
export function repoDateNote(date: string | null | undefined): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(date ?? "");
  return m ? `REPO'D ${m[2]}/${m[3]}/${m[1]}` : "";
}

export interface ExpenseLine {
  kind: "main" | "fuel";
  description: string;
  amountCents: number;
  /** How the amount was worked out, in plain words, for the review screen. */
  basis: string;
}

export interface ExpenseDraft {
  lines: ExpenseLine[];
  /** Things the scheduler must fix or check before approving. Empty = ready. */
  problems: string[];
  serialInfo: SerialInfo | null;
  listPriceCents: number | null;
}

const usd = (cents: number) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
const pctOf = (cents: number, pct: number) => Math.round((cents * pct) / 100);
const TYPE_WORD: Record<JobType, string> = {
  new: "NEW", used: "USED", shop_build: "SHOP BUILD", inv_haul: "INV HAUL", repo: "REPO", attempted_repo: "ATTEMPTED REPO", delivery_attempt: "DELIVERY ATTEMPT", private_move: "PRIVATE MOVE",
};

export function draftExpenses(input: ExpenseInput, prices: PriceRow[], repoRates: RepoRate[], settings: PricingSettings): ExpenseDraft {
  const problems: string[] = [];
  const lines: ExpenseLine[] = [];
  const name = input.customerName.trim().toUpperCase();
  const serialInfo = parseSerial(input.serial);
  const needsPrice = input.jobType === "new" || input.jobType === "used" || input.jobType === "shop_build" || input.jobType === "inv_haul";
  const needsMiles = input.jobType === "shop_build" || input.jobType === "inv_haul" || input.jobType === "repo" || (input.jobType === "new" && input.moody);

  const needsSerial = input.jobType !== "attempted_repo" && input.jobType !== "delivery_attempt" && input.jobType !== "private_move";
  if (!input.serial.trim() && needsSerial) problems.push("No serial number on this job.");
  else if (!serialInfo && needsSerial) problems.push(`Can't read style and size from serial "${input.serial}".`);

  let listPriceCents: number | null = null;
  if (serialInfo) {
    const row = prices.find((p) => p.style === serialInfo.style && p.width === serialInfo.width && p.length === serialInfo.length);
    if (row) listPriceCents = row.priceCents;
    else if (needsPrice) problems.push(`${sizeLabel(serialInfo)} isn't on the price sheet.`);
  }
  if (needsMiles && (input.miles === null || !(input.miles >= 0))) problems.push("Miles are missing.");
  if (input.jobType === "repo" && !input.lotTakenTo.trim()) problems.push("Lot taken to is missing.");

  const building = serialInfo ? sizeLabel(serialInfo) : "";
  const memo = (extra = "") =>
    [TYPE_WORD[input.jobType], name, building, input.serial.trim() && `SN ${input.serial.trim().toUpperCase()}`, extra].filter(Boolean).join(" · ");

  switch (input.jobType) {
    case "new":
    case "used": {
      if (listPriceCents === null) break;
      // A New building from the Moody lot pays like a shop build: 10% for 0–50 mi, +1% per 50 mi after.
      const moody = input.jobType === "new" && input.moody;
      if (moody && input.miles === null) break; // "Miles are missing" is already flagged
      const pct = input.jobType === "used" ? PERCENT_RULES.used : moody ? shopBuildPercent(input.miles!) : PERCENT_RULES.new;
      lines.push({
        kind: "main",
        description: memo(moody ? `MOODY · ${input.miles} mi` : ""),
        amountCents: pctOf(listPriceCents, pct),
        basis: `${pct}% of ${usd(listPriceCents)} (${building} list price)${moody ? ` · Moody lot, ${input.miles} miles` : ""}`,
      });
      break;
    }
    case "shop_build": {
      if (listPriceCents === null || input.miles === null) break;
      const pct = shopBuildPercent(input.miles);
      lines.push({
        kind: "main",
        description: memo(`${input.miles} mi`),
        amountCents: pctOf(listPriceCents, pct),
        basis: `${pct}% of ${usd(listPriceCents)} (${building} list price) for ${input.miles} miles`,
      });
      break;
    }
    case "inv_haul": {
      if (listPriceCents === null || input.miles === null) break;
      const pct = invHaulPercent(input.miles);
      if (pct === null) { problems.push(`No INV HAUL rate over 150 miles (${input.miles} mi). Type a custom amount.`); break; }
      lines.push({
        kind: "main",
        description: memo(`${input.miles} mi`),
        amountCents: pctOf(listPriceCents, pct),
        basis: `INV HAUL: ${pct}% of ${usd(listPriceCents)} (${building} list price) for ${input.miles} miles`,
      });
      break;
    }
    case "repo": {
      if (input.miles === null || !serialInfo) break;
      const w = serialInfo.width;
      const rate = repoRateFor(w, input.miles, repoRates);
      if (!rate) {
        problems.push(
          !repoRates.length ? "Repo rates haven't been entered yet (Pricing page)."
          : !repoRates.some((r) => r.width === w) ? `No repo rates for ${w}' wide buildings. Type a custom amount.`
          : `No repo rate for ${w}' wide over ${Math.max(...repoRates.filter((r) => r.width === w).map((r) => r.upToMiles ?? 0))} miles. Type a custom amount.`,
        );
        break;
      }
      const tier = rate.upToMiles === null ? "top tier" : `up to ${rate.upToMiles} mi`;
      const repoNote = repoDateNote(input.repoDate);
      const where = `${input.miles} mi${input.lotTakenTo.trim() ? ` · to ${input.lotTakenTo.trim()}` : ""}${repoNote ? ` · ${repoNote}` : ""}`;
      if (rate.pct !== null) {
        if (listPriceCents === null) { problems.push(`${sizeLabel(serialInfo)} isn't on the price sheet, so the ${rate.pct}% can't be worked out.`); break; }
        const escort = input.escortCents ?? null;
        if (escort === null) problems.push(`Enter the escort fees for this ${w}' wide repo (0 if none).`);
        const pctAmt = pctOf(listPriceCents, rate.pct);
        lines.push({
          kind: "main",
          description: memo(`${where}${escort ? ` · escort ${usd(escort)}` : ""}`),
          amountCents: pctAmt + (escort ?? 0),
          basis: `${w}' wide repo, ${tier}: ${rate.pct}% of ${usd(listPriceCents)} = ${usd(pctAmt)}${escort !== null ? ` + escort ${usd(escort)}` : " + escort (not entered yet)"}`,
        });
      } else {
        lines.push({
          kind: "main",
          description: memo(where),
          amountCents: rate.amountCents ?? 0,
          basis: `${w}' wide repo, ${tier}`,
        });
      }
      if (settings.fuelChargeOn) {
        lines.push({ kind: "fuel", description: [`${name} Fuel`, repoNote].filter(Boolean).join(" · "), amountCents: settings.fuelChargeCents, basis: "Repo fuel charge (separate expense)" });
      }
      break;
    }
    case "attempted_repo": {
      const kept = input.keptPaidInFull === true;
      lines.push({
        kind: "main",
        description: memo(kept ? "customer paid to keep building" : ""),
        amountCents: kept ? settings.attemptedRepoPaidCents : settings.attemptedRepoCents,
        basis: kept ? "Attempted repo, customer paid to keep the building" : "Attempted repo",
      });
      break;
    }
    case "delivery_attempt":
      lines.push({ kind: "main", description: memo(""), amountCents: settings.deliveryAttemptCents, basis: "Delivery attempt (couldn't deliver)" });
      break;
    case "private_move":
      // Recorded only; private moves are never expensed through NetSuite.
      break;
  }
  return { lines, problems, serialInfo, listPriceCents };
}

/** Loose name match for "does the happy sheet name match the job?": ignores case, punctuation and word order. */
export function namesMatch(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z\s]/g, " ").split(/\s+/).filter(Boolean).sort().join(" ");
  return !!norm(a) && norm(a) === norm(b);
}

/**
 * Reads a pasted price sheet. Accepts lines like "CC 12x32 9695", "CC,12x32,$9,695.00" or "CC | 12 x 32 | 9695".
 * Returns rows plus the lines it couldn't read.
 */
export function parsePriceSheet(text: string): { rows: PriceRow[]; bad: string[] } {
  const rows: PriceRow[] = [];
  const bad: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^([A-Za-z]+)[\s,|;\t]+(\d{1,2})\s*[xX×]\s*(\d{1,2})[\s,|;\t]+\$?\s*([\d,]+(?:\.\d{1,2})?)\s*$/);
    if (!m) { bad.push(line); continue; }
    const cents = Math.round(Number(m[4]!.replace(/,/g, "")) * 100);
    if (!cents) { bad.push(line); continue; }
    rows.push({ style: m[1]!.toUpperCase(), width: Number(m[2]), length: Number(m[3]), priceCents: cents });
  }
  return { rows, bad };
}
