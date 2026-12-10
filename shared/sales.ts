// Sales pricing for buildings on Brett's lots. This is NOT the hauling price sheet (shared/pricing.ts) — never mix them.
// Cash prices come from the sales price sheets (they differ by style, size, and new/used).
import { parseSerial } from "./pricing";

export type Condition = "new" | "used";

/** Facebook Marketplace price is always the down payment, by building width (feet). */
export const DOWN_PAYMENT_BY_WIDTH: Record<number, number> = { 8: 100, 10: 150, 12: 250, 14: 750, 16: 1500 };
/** Rent-to-own monthly payment = (cash price + fee) / 27. Sheds of Anniston works this out on its own from the cash price. */
export const RTO_FEE: Record<Condition, number> = { used: 150, new: 300 };
export const RTO_DIVISOR = 27;

export const widthFromSerial = (serial: string): number | null => parseSerial(serial)?.width ?? null;

/** Down payment in dollars for a building width, or null if the width isn't on the list. */
export const downPayment = (width: number | null): number | null => (width !== null && DOWN_PAYMENT_BY_WIDTH[width] !== undefined ? DOWN_PAYMENT_BY_WIDTH[width]! : null);

/** Monthly rent-to-own payment in cents: (cash + $150 used / $300 new) / 27, rounded to the cent. */
export const monthlyCents = (cashCents: number | null, condition: Condition): number | null =>
  cashCents === null ? null : Math.round((cashCents + RTO_FEE[condition] * 100) / RTO_DIVISOR);

export interface SalesPrices { cashCents: number | null; downCents: number | null; monthlyCents: number | null; width: number | null }
export function salesPrices(serial: string, cashCents: number | null, condition: Condition): SalesPrices {
  const width = widthFromSerial(serial);
  const down = downPayment(width);
  return { cashCents, downCents: down === null ? null : down * 100, monthlyCents: monthlyCents(cashCents, condition), width };
}

// ---------- Lot discounts: cash price = retail sheet price minus a discount ----------

/** Percent off the retail sheet: one box for new, and one per model year for used/repos (older years share "older"). */
export interface Discounts { newPct: number; years: Record<string, number>; olderPct: number }
export const DEFAULT_DISCOUNTS: Discounts = { newPct: 20, years: { "26": 30, "25": 30, "24": 35, "23": 45, "22": 50 }, olderPct: 50 };

/** Model year (two digits) from a serial: the last two digits of its date part, e.g. ULB-305353-1224-092126 → "26". */
export function modelYear(serial: string): string | null {
  const parts = serial.trim().toUpperCase().split("-");
  const date = parts[3] ?? "";
  if (/^\d{6}$/.test(date)) return date.slice(4);
  // Older tags run the size and date together (e.g. UUTX-96941-812100419): take the last two digits of the number run.
  const m = serial.match(/(\d{6})(?:-[A-Z0-9]+)*$/i);
  return m ? m[1]!.slice(4) : null;
}

export function discountPct(serial: string, condition: Condition, d: Discounts): number {
  if (condition === "new") return d.newPct;
  const y = modelYear(serial);
  if (y && d.years[y] !== undefined) return d.years[y]!;
  return d.olderPct;
}

/** Automatic cash price in cents (rounded to the dollar), or null when the style/size isn't on the retail sheet. */
export function autoPriceCents(sheetCents: number | null, pct: number): number | null {
  return sheetCents === null ? null : Math.round((sheetCents * (100 - pct)) / 100 / 100) * 100;
}

export function cleanDiscounts(v: unknown): Discounts {
  const o = (v && typeof v === "object" ? v : {}) as Partial<Discounts>;
  const pct = (x: unknown, dflt: number) => { const n = Number(x); return Number.isFinite(n) && n >= 0 && n <= 90 ? Math.round(n * 10) / 10 : dflt; };
  const years: Record<string, number> = {};
  for (const [k, val] of Object.entries(o.years ?? DEFAULT_DISCOUNTS.years)) if (/^\d{2}$/.test(k)) years[k] = pct(val, 0);
  return { newPct: pct(o.newPct, DEFAULT_DISCOUNTS.newPct), years, olderPct: pct(o.olderPct, DEFAULT_DISCOUNTS.olderPct) };
}
