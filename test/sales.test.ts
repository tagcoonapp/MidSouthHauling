import { describe, expect, it } from "vitest";
import { downPayment, monthlyCents, salesPrices } from "../shared/sales";

describe("sales pricing", () => {
  it("FB price is the down payment by width", () => {
    expect([8, 10, 12, 14, 16].map(downPayment)).toEqual([100, 150, 250, 750, 1500]);
    expect(downPayment(11)).toBeNull();
  });
  it("monthly = (cash + 300 new / 150 used) / 27", () => {
    expect(monthlyCents(810000, "new")).toBe(Math.round((810000 + 30000) / 27));
    expect(monthlyCents(810000, "used")).toBe(Math.round((810000 + 15000) / 27));
    expect(monthlyCents(null, "new")).toBeNull();
  });
  it("reads the width from the serial", () => {
    const p = salesPrices("ULB-305353-1224-092126", 900000, "new");
    expect(p.width).toBe(12);
    expect(p.downCents).toBe(25000);
    expect(p.monthlyCents).toBe(Math.round(930000 / 27));
  });
});

import { retailPriceCents, serialStyleSize } from "../shared/retailPrices";
describe("retail sheet", () => {
  it("prices new buildings from the serial", () => {
    expect(retailPriceCents("ULB-305353-1224-092126")).toBe(939500);
    expect(retailPriceCents("UUTX-1-1016-010125")).toBe(499500);
    expect(retailPriceCents("UCLC-2-1232-010125")).toBe(1354500); // serial UCLC = sheet UCLBC
    expect(retailPriceCents("UPG-3-1224-010125")).toBe(999500); // UPG = UG
    expect(retailPriceCents("UPLG-3-1224-010125")).toBe(1119500); // UPLG = ULG
    expect(retailPriceCents("UPCS-3-810-010125")).toBe(339500);
    expect(retailPriceCents("MSLB-3-1224-010125")).toBeNull(); // metal isn't on this sheet
    expect(serialStyleSize("USUTX-239437E-1232-1")).toEqual({ code: "USUTX", size: "12x32" });
  });
});
