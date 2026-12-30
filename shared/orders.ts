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
