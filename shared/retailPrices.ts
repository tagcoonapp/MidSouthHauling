// Premier Portable Buildings retail (cash) price sheet, price code 5395, rev 10/7/2025 ("2025 PPB PRICES").
// New buildings only. This is the SALES sheet, not the hauling price sheet (shared/pricing.ts). Dollars, cash price.
// The sheet's own RTO36M/RTO48M columns are not used: the monthly payment is worked out with shared/sales.ts.

export const RETAIL_SHEET_NAME = "2025 PPB retail prices (5395, rev 10/7/2025)";

type Table = Record<string, number>;
const t = (s: string): Table => Object.fromEntries(s.trim().split(/\s+/).map((pair) => { const [size, price] = pair.split("="); return [size!, Number(price)]; }));

export const RETAIL_PRICES: Record<string, Table> = {
  // Page 1
  UPLBC: t("12x32=13645 12x36=14995 12x40=16395 14x32=17295 14x36=19045 14x40=20795 16x32=19445 16x36=21445 16x40=23445"),
  ULBC: t(`8x16=6445 10x16=6945 10x20=8395 10x24=9795 12x16=8295 12x20=9745 12x24=11145 12x32=13295 12x36=14645 12x40=16045
    14x24=13495 14x32=16945 14x36=18695 14x40=20445 16x32=19095 16x36=21095 16x40=23095`),
  ULB: t(`8x12=3795 8x16=5045 10x12=4995 10x14=5095 10x16=5395 10x20=6845 12x12=5495 12x14=5945 12x16=6545 12x20=7995 12x24=9395
    12x32=11545 12x36=12895 12x40=14295 14x24=11545 14x32=14995 14x36=16745 14x40=18495 16x32=16995 16x36=18995 16x40=20995`),
  UCLBC: t("12x24=11395 12x32=13545 12x36=14895 12x40=16295 14x24=13745 14x32=17195 14x36=18945 14x40=20695 16x32=19345 16x36=21345 16x40=23345"),
  USLBC: t(`10x20=8545 12x20=9895 12x24=11295 12x32=13445 12x36=14795 12x40=16195 14x24=13645 14x32=17095 14x36=18845 14x40=20595
    16x32=19245 16x36=21245 16x40=23245`),
  ULG: t("12x20=9695 12x24=11195 12x32=13545 12x36=14995 12x40=16995 14x24=13445 14x32=17095 14x36=18995 14x40=20845 16x32=19245 16x36=21345 16x40=23495"),
  USLB: t(`8x16=5295 10x14=5345 10x16=5645 10x20=7095 12x14=6195 12x16=6795 12x20=8245 12x24=9595 12x32=11795 12x36=13145 12x40=14545
    14x24=11795 14x32=15245 14x36=16995 14x40=18745 16x32=17245 16x36=19195 16x40=21245`),
  // Page 2
  UUTX: t(`8x12=3495 8x16=4495 10x12=4345 10x16=4995 10x20=6145 12x12=4995 12x16=6145 12x20=7145 12x24=8195 12x32=10745 12x36=12095
    12x40=13395 14x24=10495 14x32=13645 14x36=15145 14x40=16695 16x32=15395 16x36=17095 16x40=18895`),
  UC: t(`8x16=5895 10x16=6545 10x20=7695 10x24=8945 12x16=7895 12x20=8895 12x24=9945 12x32=12495 12x36=13845 12x40=15145 14x24=12445
    14x32=15595 14x36=17095 14x40=18645 16x32=17495 16x36=19195 16x40=20995`),
  UG: t("12x20=8845 12x24=9995 12x32=12745 12x36=14195 12x40=15595 14x24=12395 14x32=15745 14x36=17395 14x40=19045 16x32=17645 16x36=19445 16x40=21395"),
  UPGS: t("6x10=3395 8x10=3395 8x12=3495 8x16=4495 10x12=4345 10x16=4995"),
  UCC: t("12x24=10195 12x32=12745 12x36=14095 12x40=15395 14x24=12695 14x32=15845 14x36=17345 14x40=18895 16x32=17745 16x36=19445 16x40=21245"),
  USUTX: t(`8x16=4745 10x16=5245 10x20=6395 12x16=6395 12x20=7395 12x24=8395 12x32=10995 12x36=12295 12x40=13645 14x24=10745 14x32=13895
    14x36=15395 14x40=16945 16x32=15595 16x36=17345 16x40=19145`),
  UPCS: t("6x10=3395 8x10=3395 8x12=3495 8x16=4495 10x12=4345 10x16=4995"),
  UPC: t("12x32=12845 12x36=14195 12x40=15495 14x32=15945 14x36=17445 14x40=18995 16x32=17845 16x36=19545 16x40=21345"),
};

/** Serial prefixes that are named differently on the sheet. */
const SERIAL_TO_SHEET: Record<string, string> = { UCLC: "UCLBC", UPG: "UG", UPLG: "ULG" };

export const RETAIL_NAMES: Record<string, string> = {
  UPLBC: "Premier Lofted Barn Cabin", ULBC: "Lofted Barn Cabin", ULB: "Lofted Barn", UCLBC: "Center Lofted Barn Cabin",
  USLBC: "Side Lofted Barn Cabin", ULG: "Lofted Garage", USLB: "Side Lofted Barn", UUTX: "Utility", UC: "Cabin", UG: "Garage",
  UPGS: "Premier Garden Shed", UCC: "Center Cabin", USUTX: "Side Utility", UPCS: "Premier Cottage Shed", UPC: "Premier Cabin",
};

/** Sheet code and size ("12x24") read from a serial like "ULB-305353-1224-092126". */
export function serialStyleSize(serial: string): { code: string; size: string } | null {
  const m = serial.trim().toUpperCase().replace(/\s+/g, "").match(/^([A-Z]+)-\d+[A-Z]?-(\d{3,4})(?:-|$)/);
  if (!m) return null;
  const s = m[2]!;
  const width = s.length === 4 ? s.slice(0, 2) : s.slice(0, 1);
  const length = s.length === 4 ? s.slice(2) : s.slice(1);
  return { code: SERIAL_TO_SHEET[m[1]!] ?? m[1]!, size: `${Number(width)}x${Number(length)}` };
}

/** Retail cash price in cents for a NEW building, from its serial; null when the style or size isn't on the sheet. */
export function retailPriceCents(serial: string): number | null {
  const ss = serialStyleSize(serial);
  const dollars = ss ? RETAIL_PRICES[ss.code]?.[ss.size] : undefined;
  return dollars === undefined ? null : dollars * 100;
}

/** "Lofted Barn 12x24" for the sales side, from the serial; "" when unreadable. */
export function salesSize(serial: string): string {
  const ss = serialStyleSize(serial);
  if (!ss) return "";
  return `${RETAIL_NAMES[ss.code] ?? ss.code} ${ss.size}`;
}
