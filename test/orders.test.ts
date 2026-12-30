import { describe, expect, it } from "vitest";
import { orderProblems, rtoFields, rtoStyle, stateName, type OrderAnswers } from "../shared/orders";

const a: OrderAnswers = {
  name: { first: "Test", last: "Customer" }, email: "t@example.com", phone: "(256) 555-0100",
  address: { street: "1 Main St", street2: "", city: "Gadsden", state: "AL", zip: "35901" },
  ssn: "123-45-6789", ref1: { first: "A", last: "B" }, ref1Phone: "2565550101", ref2: { first: "C", last: "D" }, ref2Phone: "2565550102",
  blocks: "I plan to have blocks on site at the time of delivery", agreed: ["consent", "path", "rep", "cancel"],
};

describe("order forms", () => {
  it("knows what's missing", () => {
    expect(orderProblems("rto", a, new Set(["license", "second_id"]), true)).toEqual([]);
    expect(orderProblems("rto", a, new Set(["license"]), false)).toEqual(["a picture of your second ID", "your signature"]);
    expect(orderProblems("cash", { ...a, payPlan: undefined }, new Set(["license"]), true)).toEqual(["how you'll pay"]);
  });
  it("works out the RTO Streamline values: sheet price, negative discount, warranty, monthly check", () => {
    const f = rtoFields({ condition: "new", serial: "ULB-777777-1224-010127", sheetCents: 969500, priceCents: 775600, monthlyCents: 29837 }, a, "Lofted Barn", 12, 24);
    const v = (label: string) => f.find((x) => x.label === label)!.value;
    expect(v("Sales Price")).toBe("9695.00");
    expect(v("Option: Promotional Discount")).toBe("1 unit × -1939.00");
    expect(v("Warranty")).toBe("RTO Assurance+ ($300)");
    expect(v("Check: Monthly Payment")).toBe("$298.37"); // (9695 - 1939 + 300) / 27, matches our quote
    expect(v("State")).toBe("Alabama");
    expect(v("Cell / Home / Work Phone")).toBe("2565550100");
    expect(v("Building Condition")).toBe("On Lot New");
    expect(rtoFields({ condition: "used", serial: "", sheetCents: null, priceCents: null, monthlyCents: null }, a, "", null, null)
      .find((x) => x.label === "Warranty")!.value).toBe("RTO Assurance ($150)");
    expect(rtoStyle("Lofted Garage")).toBe("Lofted Barn Garage");
    expect(stateName("tn")).toBe("Tennessee");
  });
});
