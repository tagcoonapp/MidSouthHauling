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
    expect(retailPriceCents("ULB-305353-1224-092126")).toBe(969500);
    expect(retailPriceCents("UUTX-1-1016-010125")).toBe(519500);
    expect(retailPriceCents("UCLC-2-1232-010125")).toBe(1384500); // serial UCLC = sheet UCLBC
    expect(retailPriceCents("UPG-3-1224-010125")).toBe(1029500); // UPG = UG
    expect(retailPriceCents("UPLG-3-1224-010125")).toBe(1149500); // UPLG = ULG
    expect(retailPriceCents("UPCS-3-810-010125")).toBe(349500);
    expect(retailPriceCents("MSLB-3-1224-010125")).toBeNull(); // metal isn't on this sheet
    expect(serialStyleSize("USUTX-239437E-1232-1")).toEqual({ code: "USUTX", size: "12x32" });
  });
});

import { matchesSearch, type InventoryItem } from "../shared/inventory";
describe("inventory search", () => {
  const item = (o: Partial<InventoryItem>): InventoryItem => ({
    id: "1", serial: "", size: "", lot: "hollis", details: "", priceCents: null, condition: "new", sheetCents: null, discountPct: 0, autoCents: null, priceManual: false, modelYear: null, downCents: null, monthlyCents: null,
    title: "", description: "", status: "available", soaStatus: "none", soaUrl: "", soaError: "", fbStatus: "none", fbAt: null,
    deliveredAt: null, deliveredCustomer: null, photos: [], tag: null, createdAt: "", ...o,
  });
  it("finds sizes however they're written, without 10x16 matching 10x160 or 110x16", () => {
    const a = item({ title: "New Red 10×16 Utility Shed" });
    expect(matchesSearch(a, "Hollis", "10x16")).toBe(true);
    expect(matchesSearch(a, "Hollis", "10 x 16")).toBe(true);
    expect(matchesSearch(item({ title: "12×16 Cabin" }), "Hollis", "2x16")).toBe(false);
    expect(matchesSearch(item({ size: "Lofted Barn 10x16" }), "Hollis", "10x16")).toBe(true);
  });
  it("matches every word: repo, used, lot, no serial", () => {
    const r = item({ details: "Repo from Bob", condition: "used", title: "12×32 Cabin" });
    expect(matchesSearch(r, "Hollis Crossroads", "repo 12x32 hollis")).toBe(true);
    expect(matchesSearch(r, "Hollis Crossroads", "repo piedmont")).toBe(false);
    expect(matchesSearch(r, "Hollis Crossroads", "no serial")).toBe(true);
    expect(matchesSearch(item({ serial: "ULB-1-1224-1" }), "Hollis", "no serial")).toBe(false);
  });
});

import { autoPriceCents, DEFAULT_DISCOUNTS, discountPct, modelYear } from "../shared/sales";
describe("lot discounts", () => {
  it("reads the model year from the serial date", () => {
    expect(modelYear("ULB-305353-1224-092126")).toBe("26");
    expect(modelYear("USUTX-277345-1016-092725-AWR")).toBe("25");
    expect(modelYear("UC-288842E-1240-031826")).toBe("26");
    expect(modelYear("UUTX-96941-812100419")).toBe("19");
  });
  it("new 20%, used by year, older half off", () => {
    expect(discountPct("ULB-1-1224-092126", "new", DEFAULT_DISCOUNTS)).toBe(20);
    expect(discountPct("ULB-1-1224-092125", "used", DEFAULT_DISCOUNTS)).toBe(30);
    expect(discountPct("ULB-1-1224-092124", "used", DEFAULT_DISCOUNTS)).toBe(35);
    expect(discountPct("ULB-1-1224-092123", "used", DEFAULT_DISCOUNTS)).toBe(45);
    expect(discountPct("ULB-1-1224-092122", "used", DEFAULT_DISCOUNTS)).toBe(50);
    expect(discountPct("ULB-1-1224-092119", "used", DEFAULT_DISCOUNTS)).toBe(50);
    expect(autoPriceCents(939500, 20)).toBe(751600);
  });
});

import { pricingSerial } from "../shared/inventory";
import { retailPriceCents as sheetFor, salesSize as sizeFor } from "../shared/retailPrices";
import { modelYear as yearOf } from "../shared/sales";
describe("no serial: style and size typed in", () => {
  it("prices like a real serial", () => {
    const ps = pricingSerial("", "ULB", "12x24", "23");
    expect(sizeFor(ps)).toBe("Lofted Barn 12x24");
    expect(sheetFor(ps)).toBe(sheetFor("ULB-305353-1224-092126"));
    expect(yearOf(ps)).toBe("23");
    expect(pricingSerial("", "ULB", "8x12")).toMatch(/^ULB-0-812-/);
    expect(pricingSerial("UC-1-1024-010125", "ULB", "12x24")).toBe("UC-1-1024-010125");
    expect(pricingSerial("", "ULB", "")).toBe("");
  });
});
