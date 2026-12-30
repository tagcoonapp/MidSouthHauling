// Brett's lot inventory: buildings for sale on shedsofanniston.com (WordPress) and Facebook Marketplace.
import { parseSerial, sizeLabel } from "./pricing";

export const INVENTORY_LOTS = [
  { key: "hollis", name: "Hollis Crossroads" },
  { key: "piedmont", name: "Piedmont" },
  { key: "glencoe", name: "Glencoe" },
  { key: "anniston", name: "Anniston" },
] as const;
export type InventoryLot = (typeof INVENTORY_LOTS)[number]["key"];
export const lotName = (k: string) => INVENTORY_LOTS.find((l) => l.key === k)?.name ?? k;
export const isInventoryLot = (k: unknown): k is InventoryLot => INVENTORY_LOTS.some((l) => l.key === k);

export type SoaStatus = "none" | "posted" | "remove" | "removed";
export type FbStatus = "none" | "draft" | "posted";

export interface InventoryItem {
  id: string;
  serial: string;
  /** "LBC 12x24" from the serial, when it can be read. */
  size: string;
  lot: string;
  details: string;
  /** Cash price from the sales price sheet (what goes on Sheds of Anniston). Not the hauling price. */
  priceCents: number | null;
  condition: "new" | "used";
  /** Retail sheet price for this style/size (null if not on the sheet). */
  sheetCents: number | null;
  /** Percent off the sheet for this building (new box, or its model year's box). */
  discountPct: number;
  /** Sheet price minus the discount. */
  autoCents: number | null;
  /** true when Brett typed the price instead of using the automatic one. */
  priceManual: boolean;
  /** Two-digit model year from the serial. */
  modelYear: string | null;
  /** Facebook price: the down payment for the building's width. */
  downCents: number | null;
  /** Rent-to-own monthly: (cash + $300 new / $150 used) / 27. */
  monthlyCents: number | null;
  title: string;
  description: string;
  /** sold = a task came in for it (taken down from the sites); delivered = that job was expensed. */
  status: "available" | "sold" | "delivered" | "archived";
  soaStatus: SoaStatus;
  soaUrl: string;
  soaError: string;
  fbStatus: FbStatus;
  /** No serial: style (retail sheet code), size and model year typed in. */
  manualStyle?: string;
  manualSize?: string;
  manualYear?: string;
  /** New pictures replaced the old ones after it was posted: redo the pictures on Sheds of Anniston and the Facebook draft. */
  photosChanged?: boolean;
  /** The price changed after it was posted (new retail sheet): update the price and description on SOA and the FB draft. */
  priceChanged?: boolean;
  /** When the FB draft was made or Brett posted it. */
  fbAt: string | null;
  deliveredAt: string | null;
  deliveredCustomer: string | null;
  photos: { id: string; url: string }[];
  /** Private picture of the serial tag (never posted). */
  tag: { id: string; url: string } | null;
  createdAt: string;
}

export const sizeFromSerial = (serial: string) => { const p = parseSerial(serial); return p ? sizeLabel(p) : ""; };

/** Uppercase letters and digits only. */
export const serialKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
/** The building's own number + size ("305353-1016"), which stays the same if the prefix is typed differently (U vs M…). */
export function serialCore(s: string): string {
  const m = s.toUpperCase().replace(/\s+/g, "").match(/^[A-Z]+-(\d+[A-Z]?)-(\d{3,4})\b/);
  return m ? `${m[1]}-${m[2]}` : "";
}
export function sameBuilding(a: string, b: string): boolean {
  if (!a.trim() || !b.trim()) return false;
  if (serialKey(a) === serialKey(b)) return true;
  const ca = serialCore(a);
  return !!ca && ca === serialCore(b);
}

const LOTS_TEXT = INVENTORY_LOTS.map((l) => `${l.key} (${l.name})`).join(", ");

/** Claude in Chrome: copy what's already on shedsofanniston.com into the Inventory tab. */
export function soaImportPrompt(siteUrl: string): string {
  return `Please copy my current building listings from shedsofanniston.com into the Inventory tab of my hauling site.

1. Open https://shedsofanniston.com and go through EVERY building listing on the site (every page). Only read; don't change anything there.
2. For each building, collect:
   - title (the listing's title, exactly as written)
   - description (the full listing text)
   - price (in dollars, a number; leave out if there is none)
   - serial (the building's serial / inventory number, like ULB-305353-1016-092126, if the listing shows one; otherwise leave blank)
   - lot: which lot it sits on, one of: ${LOTS_TEXT}. Leave blank if the listing doesn't say.
   - price: the CASH price (not the monthly or down payment)
   - condition: "new" or "used"
   - url (the listing's own web address)
   - photoUrls: the web address of every photo in that listing, in order (full-size image links, not thumbnails if you can tell)
3. Open ${siteUrl}/inventory (I'm signed in), click "📥 Copy in from Sheds of Anniston", paste everything as a JSON list, for example:
   [{"title":"12x24 Lofted Barn","description":"…","price":8995,"condition":"new","serial":"ULB-305353-1224-092126","lot":"hollis","url":"https://shedsofanniston.com/…","photoUrls":["https://shedsofanniston.com/wp-content/uploads/…jpg"]}]
   and click "Add to inventory". Listings already there (same link or serial) are skipped, so it's safe to run again.
4. Tell me how many were added, and list any listing without a serial number so I can fill those in.`;
}

/** Claude in Chrome: post new buildings to shedsofanniston.com and make Facebook Marketplace drafts. */
/** A Facebook listing Brett posted this many days ago gets redone and put back in drafts for him to repost. */
export const RELIST_DAYS = 7;
export const needsPost = (i: InventoryItem) => i.status === "available" && (i.soaStatus === "none" || i.fbStatus === "none" || !!i.photosChanged || !!i.priceChanged);
export const needsRemove = (i: InventoryItem) => i.soaStatus === "remove" || (i.status !== "available" && i.fbStatus !== "none");
export const needsRelist = (i: InventoryItem, now = Date.now()) =>
  i.status === "available" && i.fbStatus === "posted" && !!i.fbAt && now - Date.parse(i.fbAt) > RELIST_DAYS * 86_400_000;
export const needsUpdate = (i: InventoryItem) => needsPost(i) || needsRemove(i) || needsRelist(i);

/** Claude in Chrome: the one "update" run — post new buildings, delete sold ones, redo old Facebook listings. */
export function updatePrompt(siteUrl: string): string {
  return `Please update my building listings on shedsofanniston.com (WordPress) and Facebook Marketplace.

RULES:
- On Facebook, ONLY ever save listings as DRAFTS. Never click Publish/Post on Facebook. I post them myself.
- Prices: Sheds of Anniston gets the CASH price. Facebook's price box gets the DOWN PAYMENT. Both are shown on each building
  on my Inventory page. Never use any other price, and skip a building that has no cash price yet (tell me at the end).

1. Open ${siteUrl}/inventory?view=update (I'm signed in). It shows three groups. Open each building to see its title,
   description, price, serial, lot and photos. Use its "Download photos" button to get the photos.

2. NEW: buildings marked "Needs SOA" and/or "Needs FB draft".
   - Needs SOA: in the shedsofanniston.com WordPress admin, add a new listing the same way as my other building listings.
     Use the title and description exactly as given. The price on Sheds of Anniston is the CASH PRICE (the site works out the
     monthly payment by itself). Add the photos in the order shown, put the serial number in the
     listing (where my other listings keep it, or at the end of the description as "Serial: …"), and pick the same filter tags
     my other listings use: the building's lot, its style/type, its size, and new or used. Publish it.
     Back on my Inventory page, paste the new listing's web address into the building's "Sheds of Anniston link" box,
     then click "✓ On Sheds of Anniston".
   - Needs FB draft: on Facebook Marketplace, create a listing (Item for sale) with the same title and description. The Facebook
     PRICE is the "Down" amount shown on my Inventory page (never the cash price; the full pricing is already in the description),
     add the photos, set the location to the lot's town, and SAVE AS DRAFT. Then click "✓ FB draft saved" on my Inventory page.

3. SOLD: buildings marked "Delete from SOA" and/or "Delete from FB". A customer bought them (or they were delivered), so they come down now.
   - Search shedsofanniston.com's WordPress admin for each one (use its link, serial or title) and move that listing to Trash.
   - Search my Facebook Marketplace listings (active AND drafts) for each one (title, price, photos) and delete it.
   - Then click "✓ Deleted everywhere" for that building.
   - Also look through my Sheds of Anniston and Facebook listings for any building that is NOT in the "On the lots" list on my
     Inventory page (match by serial, then title and photos). Don't delete those; list them for me at the end so I can check.

3b. NEW PICTURES: buildings marked "Pictures changed". I took new pictures of a building that's already listed.
   - On Sheds of Anniston, open its listing (the "Sheds of Anniston link" on my Inventory page), delete ALL the old photos and add the
     new ones from "Download photos" in the order shown, update the title and description to match my Inventory page, and update it.
   - On Facebook, delete its old listing (active or draft) and create a new one with the new photos, title, description and the
     DOWN PAYMENT as the price. SAVE AS DRAFT. Do not publish.
   - Then click "✓ New pictures posted" for that building.

3c. NEW PRICES: buildings marked "Price changed". The price went up on the new retail sheet.
   - On Sheds of Anniston, open its listing (its "Sheds of Anniston link"), set the price to the CASH PRICE now shown on my
     Inventory page, replace the description with the one on my Inventory page (it has the new cash and monthly prices), and update it.
   - On Facebook, open its listing (active or draft) and replace the description with the one on my Inventory page. The Facebook
     price stays the DOWN PAYMENT. If it was a draft, SAVE AS DRAFT again; if it was posted, just save the changes.
   - Then click "✓ New price posted" for that building.

4. OLD FACEBOOK LISTINGS: buildings marked "Redo FB listing" (I posted them over ${RELIST_DAYS} days ago).
   - On my Inventory page click "✨ Write listing with Claude" to get a fresh title and description, and wait for it.
   - On Facebook, delete the old listing, then create a new one with the new title, description, the DOWN PAYMENT as the price, and photos
     (try a different first photo if there are several) and SAVE AS DRAFT. Do not publish.
   - Click "✓ FB draft saved" for that building.

5. Don't change anything else. When you're done, tell me what you posted, deleted and redid, and anything you couldn't do.`;
}

/** Claude in Chrome: collect the shedsofanniston.com filter links (one per lot, style, etc.) Brett sends customers. */
export function soaLinksPrompt(siteUrl: string): string {
  return `Go to https://shedsofanniston.com and open the page that lists the buildings for sale.
The site can filter the buildings by lot, by building style/type, and by other tags.

1. For each lot (Hollis Crossroads, Piedmont, Glencoe, Anniston / Jeff Key Motors), select only that lot's filter and copy the page link from the address bar.
   If picking a filter doesn't change the address bar, look for a shareable link instead (a "Share" or "Copy link" button, or the filter's own link).
   Check that the copied link opens the site with that filter already selected. If no link does that, tell me instead of guessing.
2. Do the same for each building style/type filter (Lofted Barn, Utility, Garage, Cabin, etc.) and any other useful tags.
3. Open ${siteUrl}/inventory and click "Edit links" under "Sheds of Anniston links".
   Add one row per link: a short label (like "Glencoe lot" or "Lofted barns") and the link. Keep any links already there. Click Save.
4. Tell me which links you added and any filters you couldn't get a link for.`;
}

/** "10x16" from a listing title like "New Red 10×16 Utility Shed" (for buildings that don't have a serial yet). */
export function sizeFromTitle(title: string): string {
  const m = title.match(/\b(\d{1,2})\s*[x×X]\s*(\d{1,2})\b/);
  return m ? `${Number(m[1])}x${Number(m[2])}` : "";
}

/** Everything a search box should match: serial, size (10x16), style, lot, new/used, repo, notes, title. */
export function searchText(i: InventoryItem, lotLabel: string): string {
  const repo = /\brepo\b/i.test(i.details) ? "repo" : "";
  return [i.serial, i.size, sizeFromTitle(i.title), i.title, lotLabel, i.lot, i.details, i.condition, repo, i.serial ? "" : "no serial needs serial",
    i.status === "sold" ? "sold" : "", i.photos.length ? "" : "no photos"]
    .join(" ").toLowerCase().replace(/(\d)\s*[x×]\s*(\d)/g, "$1x$2");
}

/** Every word in the search must match (so "10x16 used hollis" narrows down). */
export function matchesSearch(i: InventoryItem, lotLabel: string, query: string): boolean {
  const words = query.toLowerCase().replace(/(\d)\s*[x×]\s*(\d)/g, "$1x$2").split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = searchText(i, lotLabel);
  return words.every((w) => (/^\d+x\d+$/.test(w) ? new RegExp(`(^|[^\\d])${w}($|[^\\d])`).test(hay) : hay.includes(w)));
}

/**
 * The serial to price a building by: its real serial, or (no serial yet) one made from the style, size and model year
 * typed in, like "ULB-0-1224-010125", so the retail sheet, discount, down payment and size work the same way.
 */
export function pricingSerial(serial: string, style = "", size = "", year = ""): string {
  if (serial.trim()) return serial;
  const m = size.match(/^(\d{1,2})x(\d{1,2})$/);
  if (!style || !m) return "";
  return `${style}-0-${Number(m[1])}${m[2]!.padStart(2, "0")}-0101${/^\d{2}$/.test(year) ? year : "00"}`;
}
