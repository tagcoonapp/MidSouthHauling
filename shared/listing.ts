// Listing text in the Sheds of Anniston house style. Claude supplies the parts it sees in the photos (color, style,
// features, a one-line hook and "good for"); everything with a number or an address is filled in here so it's always exact.
import { serialStyleSize } from "./retailPrices";

export const LOT_LOCATIONS: Record<string, string> = {
  hollis: "Premier Buildings of Hollis Crossroads – 10139 Highway 9, Delta, AL",
  piedmont: "Premier Buildings of Piedmont – 351 US 278 Bypass East, Piedmont, AL 36272",
  glencoe: "321 Chastain Blvd W, Glencoe, AL 35905",
  anniston: "Serving Heflin, Anniston, Oxford, Piedmont, Jacksonville, Gadsden, Talladega & surrounding Alabama areas",
};

export interface ListingParts {
  color: string; // "Green"
  style: string; // "Utility Storage Shed"
  hook: string; // "Brand new utility shed at 20% off this month!"
  features: string[]; // bullets after the size bullet
  goodFor: string; // "Great for storing your mower, tools, and yard equipment."
}

export interface ListingFacts {
  serial: string;
  condition: "new" | "used";
  lot: string;
  cashCents: number | null;
  sheetCents: number | null;
  pct: number | null; // discount off the sheet; null when Brett set the price by hand
  downCents: number | null;
  monthlyCents: number | null;
}

const money = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;
const tidy = (s: string) => s.replace(/\s+/g, " ").trim();
const titleCase = (s: string) => tidy(s).replace(/\b([a-z])/g, (m) => m.toUpperCase());

export function buildListing(p: ListingParts, f: ListingFacts): { title: string; description: string } {
  const ss = serialStyleSize(f.serial);
  const [w, l] = ss ? ss.size.split("x").map(Number) as [number, number] : [0, 0];
  const size = ss ? `${w}×${l}` : "";
  const what = [titleCase(p.color), size, titleCase(p.style)].filter(Boolean).join(" ");
  const off = f.pct ? `${f.pct}% OFF` : "";
  const title = f.condition === "new" ? [`NEW ${what}`, off].filter(Boolean).join(" – ") : [off, `Used ${what}`].filter(Boolean).join(" ");
  const headline = [off, `${f.condition === "new" ? "NEW" : "USED"} ${what}`.toUpperCase()].filter(Boolean).join(" – ");

  const hook = tidy(p.hook).replace(/[.!]?$/, "!");
  const down = f.downCents !== null ? money(f.downCents) : null;
  const pricing = [
    f.cashCents !== null && `Cash price: ${money(f.cashCents)}${f.sheetCents !== null && f.pct ? ` (${f.condition === "new" ? "regular" : "new is"} ${money(f.sheetCents)})` : ""}`,
    down && `${down} down to deliver`,
    f.monthlyCents !== null && `${money(f.monthlyCents)}/month plus tax for 60 months (rent-to-own)`,
    "No credit check",
  ].filter(Boolean) as string[];
  const features = [ss && `${w}′ x ${l}′ (${w * l} sq ft)`, ...p.features.map(tidy).filter(Boolean)].filter(Boolean) as string[];
  const bullets = (xs: string[]) => xs.map((x) => `• ${x}`).join("\n");

  const description = [
    `${headline}\n${hook}${down ? ` Only ${down} down – no credit check!` : ""}`,
    `PRICING\n${bullets(pricing)}`,
    `FEATURES\n${bullets(features)}`,
    tidy(p.goodFor),
    `LOCATION & DELIVERY\n${bullets(["FREE delivery up to 50 miles", LOT_LOCATIONS[f.lot] ?? ""].filter(Boolean))}`,
    "Call or text Brett: (256) 399-3562",
  ].filter(Boolean).join("\n\n");
  return { title: title.slice(0, 200), description };
}
