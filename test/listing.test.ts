import { describe, expect, it } from "vitest";
import { buildListing } from "../shared/listing";

describe("SOA-style listing", () => {
  it("matches the Sheds of Anniston layout for a new shed", () => {
    const out = buildListing(
      { color: "green", style: "Utility Storage Shed", hook: "Brand new utility shed at 20% off this month!", features: ["Classic utility style with tall walls", "Sage green siding with white trim and gray metal roof", "Double doors on the end"], goodFor: "Great for storing your mower, tools, and yard equipment." },
      { serial: "UUTX-305353-1016-092126", condition: "new", lot: "hollis", cashCents: 399600, sheetCents: 499500, pct: 20, downCents: 15000, monthlyCents: 15911 },
    );
    expect(out.title).toBe("NEW Green 10×16 Utility Storage Shed – 20% OFF");
    expect(out.description).toBe(`20% OFF – NEW GREEN 10×16 UTILITY STORAGE SHED
Brand new utility shed at 20% off this month! Only $150 down – no credit check!

PRICING
• Cash price: $3,996 (regular $4,995)
• $150 down to deliver
• $159.11/month plus tax for 60 months (rent-to-own)
• No credit check

FEATURES
• 10′ x 16′ (160 sq ft)
• Classic utility style with tall walls
• Sage green siding with white trim and gray metal roof
• Double doors on the end

Great for storing your mower, tools, and yard equipment.

LOCATION & DELIVERY
• FREE delivery up to 50 miles
• Premier Buildings of Hollis Crossroads – 10139 Highway 9, Delta, AL

Call or text Brett: (256) 399-3562`);
  });
  it("used titles lead with the discount and say 'new is'", () => {
    const out = buildListing(
      { color: "Blue", style: "Lofted Barn Cabin", hook: "Tons of room for the money", features: [], goodFor: "" },
      { serial: "ULBC-1-1240-0125", condition: "used", lot: "piedmont", cashCents: 1052675, sheetCents: 1619500, pct: 35, downCents: 25000, monthlyCents: 39544 },
    );
    expect(out.title).toBe("35% OFF Used Blue 12×40 Lofted Barn Cabin");
    expect(out.description).toContain("Tons of room for the money! Only $250 down");
    expect(out.description).toContain("• Cash price: $10,526.75 (new is $16,195)");
    expect(out.description).toContain("Piedmont – 351 US 278 Bypass East");
  });
});
