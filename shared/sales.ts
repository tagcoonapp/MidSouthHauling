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
