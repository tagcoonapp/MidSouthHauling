// Building order forms. One link per building and form; the customer (or Brett with them) fills it in.

export const ORDER_FORMS = ["cash", "rto_card", "rto"] as const;
export type OrderForm = (typeof ORDER_FORMS)[number];
export const ORDER_FORM_LABELS: Record<OrderForm, string> = {
  cash: "Pay in full",
  rto_card: "Rent to own (with card)",
  rto: "Rent to own (no card)",
};
export const isOrderForm = (v: unknown): v is OrderForm => typeof v === "string" && (ORDER_FORMS as readonly string[]).includes(v);

/** The statements every form makes the customer agree to (copied from the Jotform forms). */
export const ORDER_AGREEMENTS = {
  consent: "I agree that by submitting this application, I authorize and give this dealership my consent to submit my information to Premier Buildings and any other parties authorized by the company. This information is not reported to any credit reporting agency, or sold to solicitors.",
  path: "I agree to ensure a clear and unobstructed path to and through the location that the building will be placed. I also understand that I am responsible for any permits needed for delivery.",
  rep: "I give the dealership and it's employees the authority to act as an authorized representative for the limited purpose of signing and completing the contract for this building. My personal signature, or that from another authorized representative will be required to approve the building placement once it is delivered.",
  cancel: "Cancel Policy: If you cancel your order within 48 hours of the contract the customer will be given a full refund (if applicable) and the contract will be canceled. If you cancel your contract after 48 hours of the contract being signed the following applies to a cancellation fee: RTO customers; 8 wide $100, 10 wide $150, 12 wide $250, 14 wide $750 and 16 wide $1500. Cash customers will be refunded all but 10% of the retail selling price of the barn. To reorder or change your order after 48 hours will also incur a $300 fee.",
} as const;
export type AgreementKey = keyof typeof ORDER_AGREEMENTS;

export const BLOCKS_TEXT = "The delivery company does not provide blocks for leveling your building. While blocks are optional, your building may be unlevel if set straight on the ground. The estimates in this chart are for level ground about two blocks high. If needed on unlevel ground or higher up, please ask dealer for an estimate!";
export const BLOCK_GUIDE: [string, string][] = [["12’ length", "12 blocks"], ["16’ length", "15 blocks"], ["20’ length", "20 blocks"], ["24’ length", "26 blocks"], ["32’ length", "36 blocks"], ["40’ length", "40 blocks"]];
export const BLOCKS_CHOICES = ["I plan to have blocks on site at the time of delivery", "I do not want my building on blocks, and I understand my building may not be level."] as const;
export const EMPLOYMENT_CHOICES = ["Self Employed", "Retired", "Unemployed", "Disabled"] as const;
export const PAY_PLANS = { full: "Pay the full amount now", half: "Half down now, half on delivery" } as const;
export type PayPlan = keyof typeof PAY_PLANS;

export interface Person { first: string; last: string }
export interface Address { street: string; street2: string; city: string; state: string; zip: string }

/** Everything the customer typed (the pictures and signature are files). */
export interface OrderAnswers {
  name: Person;
  email: string;
  phone: string;
  address: Address;
  payPlan?: PayPlan; // cash
  ssn?: string; // rto forms
  ref1?: Person; ref1Phone?: string;
  ref2?: Person; ref2Phone?: string;
  employerName?: string; employerAddress?: Address; employerPhone?: string; employment?: string;
  cardCode?: string; // rto_card: security code
  blocks: string;
  agreed: AgreementKey[];
}

/** Which pictures each form asks for, and whether they're required. */
export const ORDER_FILES: Record<OrderForm, { kind: "license" | "second_id" | "card"; label: string; required: boolean }[]> = {
  cash: [
    { kind: "license", label: "Driver's License (MUST MATCH NAME ON FORM)", required: true },
    { kind: "card", label: "Picture of the card you wish to use for the down payment", required: false },
  ],
  rto_card: [
    { kind: "license", label: "Driver's License (MUST MATCH NAME ON FORM)", required: true },
    { kind: "card", label: "Form of Payment (picture of the card)", required: true },
  ],
  rto: [
    { kind: "license", label: "Driver's License (MUST MATCH NAME ON FORM)", required: true },
    { kind: "second_id", label: "Second Form of ID (Debit card, work ID, gym card, etc.)", required: true },
  ],
};

const filled = (s: unknown) => typeof s === "string" && s.trim().length > 0;
const personOk = (p?: Person) => !!p && filled(p.first) && filled(p.last);

/** What's missing from an order before it can be sent. Empty = ready. */
export function orderProblems(form: OrderForm, a: OrderAnswers, files: Set<string>, signed: boolean): string[] {
  const out: string[] = [];
  if (!personOk(a.name)) out.push("your first and last name");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(a.email ?? "")) out.push("your email");
  if ((a.phone ?? "").replace(/\D/g, "").length < 10) out.push("your phone number");
  if (!a.address || !filled(a.address.street) || !filled(a.address.city) || !filled(a.address.state) || !filled(a.address.zip)) out.push("the delivery address");
  if (form === "cash" && !a.payPlan) out.push("how you'll pay");
  if (form !== "cash") {
    if ((a.ssn ?? "").replace(/\D/g, "").length !== 9) out.push("your Social Security number");
    if (!personOk(a.ref1) || (a.ref1Phone ?? "").replace(/\D/g, "").length < 10) out.push("reference 1 name and phone");
    if (!personOk(a.ref2) || (a.ref2Phone ?? "").replace(/\D/g, "").length < 10) out.push("reference 2 name and phone");
  }
  for (const f of ORDER_FILES[form]) if (f.required && !files.has(f.kind)) out.push(f.kind === "license" ? "a picture of your driver's license" : f.kind === "card" ? "a picture of your card" : "a picture of your second ID");
  if (!a.blocks) out.push("the blocks question");
  for (const k of Object.keys(ORDER_AGREEMENTS) as AgreementKey[]) if (!a.agreed?.includes(k)) { out.push("all the agreements"); break; }
  if (!signed) out.push("your signature");
  return out;
}

// ---------- RTO Streamline: the values its contract pages ask for, worked out from an order ----------

const STATE_NAMES: Record<string, string> = { AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware", DC: "Washington DC", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming" };
export const stateName = (s: string) => { const t = (s ?? "").trim(); return STATE_NAMES[t.toUpperCase()] ?? t; };

/** Our retail sheet style names → RTO Streamline's "Building Style" choices. */
const RTO_STYLE: Record<string, string> = { "Lofted Garage": "Lofted Barn Garage", "Premier Garden Shed": "Premier Garden", "Premier Cottage Shed": "Premier Cottage" };
export const rtoStyle = (sheetName: string) => RTO_STYLE[sheetName] ?? sheetName;
/** RTO Assurance on a 60-month contract: $300 (RTO Assurance+) for new, $150 (RTO Assurance) for used. */
export const rtoWarranty = (condition: string) => (condition === "used" ? { name: "RTO Assurance", cents: 15000 } : { name: "RTO Assurance+", cents: 30000 });

export interface RtoField { bar: string; label: string; value: string; note?: string }
const onlyDigits = (s?: string) => (s ?? "").replace(/\D/g, "");
const fixed2 = (c: number) => (c / 100).toFixed(2);

/** Everything to type into RTO Streamline for one order, in page order. Empty values are left for the dealer. */
export function rtoFields(o: { condition: string; serial: string; sheetCents: number | null; priceCents: number | null; monthlyCents: number | null },
  a: OrderAnswers, style: string, width: number | null, length: number | null): RtoField[] {
  const disc = o.sheetCents !== null && o.priceCents !== null ? o.sheetCents - o.priceCents : null;
  const w = rtoWarranty(o.condition);
  const monthly = o.sheetCents !== null && disc !== null ? Math.round((o.sheetCents - disc + w.cents) / 27) : null;
  const P = "1. Primary Customer", R = "2. Rental Information", E = "3. Employer and References";
  const f: RtoField[] = [
    { bar: P, label: "Name", value: `${a.name.first} ${a.name.last}`.trim() },
    { bar: P, label: "Street Address", value: [a.address.street, a.address.street2].filter((x) => x?.trim()).join(" "), note: "Delivery address; compare to the license" },
    { bar: P, label: "City", value: a.address.city },
    { bar: P, label: "State", value: stateName(a.address.state), note: "Pick before Zip (reloads the page)" },
    { bar: P, label: "Zip", value: onlyDigits(a.address.zip).slice(0, 5) },
    { bar: P, label: "Same as Ordered By", value: "On", note: "Delivery is to this address" },
    { bar: P, label: "Cell / Home / Work Phone", value: onlyDigits(a.phone), note: "Same number in all three" },
    { bar: P, label: "Email", value: a.email },
    { bar: P, label: "Social Sec #", value: "", note: "DEALER ENTERS" },
    { bar: P, label: "Driver's License #, Date of Birth, Issue State/Dates", value: "", note: "From the license picture; DEALER ENTERS the license number" },
    { bar: R, label: "Sales Price", value: o.sheetCents === null ? "" : fixed2(o.sheetCents), note: "The retail SHEET price, not the discounted price" },
    { bar: R, label: "Building Condition", value: o.condition === "used" ? "On Lot Used" : "On Lot New" },
    { bar: R, label: "Building Style", value: style },
    { bar: R, label: "Inventory Number", value: o.serial },
    { bar: R, label: "Size Width", value: width ? String(width) : "" },
    { bar: R, label: "Size Length", value: length ? String(length) : "" },
    { bar: R, label: "Purchase Type", value: "60 Month" },
    { bar: R, label: "Warranty", value: `${w.name} ($${w.cents / 100})` },
    { bar: R, label: "Option: Promotional Discount", value: disc ? `1 unit × -${fixed2(disc)}` : "", note: disc ? "Pick it, wait, Units 1, wait, then the negative price" : "No discount" },
    { bar: R, label: "Check: Monthly Payment", value: monthly !== null ? `$${fixed2(monthly)}` : "", note: o.monthlyCents !== null ? `Our quote: $${fixed2(o.monthlyCents)} + tax` : undefined },
  ];
  if (a.employerName || a.employment || a.ref1) {
    f.push(
      { bar: E, label: "Self Employed/Retired", value: a.employment === "Self Employed" || a.employment === "Retired" ? "On" : "Off", note: a.employment || undefined },
      { bar: E, label: "Employer", value: a.employerName ?? "" },
      { bar: E, label: "Employer Address", value: [a.employerAddress?.street, a.employerAddress?.street2].filter((x) => x?.trim()).join(" ") },
      { bar: E, label: "Employer City / State / Zip", value: [a.employerAddress?.city, stateName(a.employerAddress?.state ?? ""), onlyDigits(a.employerAddress?.zip).slice(0, 5)].filter(Boolean).join(", ") },
      { bar: E, label: "Employer Phone", value: onlyDigits(a.employerPhone) },
      { bar: E, label: "Reference 1 / Phone", value: a.ref1 ? `${a.ref1.first} ${a.ref1.last} · ${onlyDigits(a.ref1Phone)}` : "" },
      { bar: E, label: "Reference 2 / Phone", value: a.ref2 ? `${a.ref2.first} ${a.ref2.last} · ${onlyDigits(a.ref2Phone)}` : "" },
    );
  }
  return f;
}
