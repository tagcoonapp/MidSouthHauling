import { describe, expect, it } from "vitest";
import { checkPhotoRead, isMoodyLot, pricingSerial, serialsMatch, type PhotoRead } from "../shared/photo-read";
import { parseSerial } from "../shared/pricing";

// What the sample happy sheet (Brenda Rory, 11/24/26) should read as.
const sample: PhotoRead = {
  happySheetFound: true,
  serialOnHappySheet: "ULBC-266321-1024-060323",
  serialOnBuilding: "LB-266321-1024-060323", // pencil on the beam, start cut off in the photo
  customerName: "Brenda Rory",
  topLineRaw: "Henagar - Rory - used - 10miles",
  topLineLot: "Henagar",
  topLineJobType: "used",
  topLineMiles: 10,
  balanceDueOnSheet: "$3085.43",
  noBalanceDue: false,
  paymentTypeOnSheet: null,
  sheetDate: "11/24/26",
  customerSigned: true,
  driverName: "Jacob W",
  repairsOrComments: null,
  unclear: "",
};
const job = { customerName: "Brenda Rory", serial: "ULBC-266321-1024-060323", jobType: "used" as const, miles: 10 };

describe("sample happy sheet", () => {
  it("decodes a 3-letter style", () => expect(parseSerial("ULBC-266321-1024-060323")).toEqual({ style: "LBC", width: 10, length: 24 }));
  it("passes every check when everything agrees", () => {
    expect(checkPhotoRead(sample, job).filter((c) => !c.ok)).toEqual([]);
  });
  it("accepts a cropped serial on the beam but not a different one", () => {
    expect(serialsMatch("LB-266321-1024-060323", "ULBC-266321-1024-060323")).toBe(true);
    expect(serialsMatch("ulbc 266321 1024 060323", "ULBC-266321-1024-060323")).toBe(true);
    expect(serialsMatch("ULBC-266321-1024-060324", "ULBC-266321-1024-060323")).toBe(false);
    expect(serialsMatch("0323", "ULBC-266321-1024-060323")).toBe(false);
  });
  it("flags a type or miles mismatch with the driver's answers", () => {
    const bad = checkPhotoRead(sample, { ...job, jobType: "new", miles: 25 }).filter((c) => !c.ok).map((c) => c.text);
    expect(bad.some((t) => t.includes("says Used"))).toBe(true);
    expect(bad.some((t) => t.includes("10 miles; driver entered 25"))).toBe(true);
  });
  it("flags a wrong serial and a different customer", () => {
    const bad = checkPhotoRead(sample, { ...job, serial: "UCC-1-1232-1", customerName: "Tom Jones" }).filter((c) => !c.ok);
    expect(bad.map((c) => c.text).join("|")).toMatch(/doesn't match the job's UCC-1-1232-1/);
    expect(bad.map((c) => c.text).join("|")).toMatch(/job is for “Tom Jones”/);
  });
  it("notes a missing plate but still checks the happy sheet", () => {
    const checks = checkPhotoRead({ ...sample, serialOnBuilding: null }, job);
    expect(checks.find((c) => c.text.startsWith("No serial plate"))?.ok).toBe(false);
    expect(checks.find((c) => c.text.startsWith("Happy sheet serial"))?.ok).toBe(true);
  });
});

describe("balance due on the sheet", () => {
  it("flags NDB when NetSuite shows a balance, and a different amount", () => {
    const ndb = checkPhotoRead({ ...sample, balanceDueOnSheet: "NDB", noBalanceDue: true }, { ...job, collectCents: 50000 });
    expect(ndb.some((c) => !c.ok && c.text.includes("no balance due"))).toBe(true);
    const diff = checkPhotoRead(sample, { ...job, collectCents: 100000 });
    expect(diff.some((c) => !c.ok && c.text.includes("$3085.43 due; NetSuite shows $1000.00"))).toBe(true);
    expect(checkPhotoRead(sample, { ...job, collectCents: 308543 }).filter((c) => !c.ok)).toEqual([]);
  });
});

describe("job names with the lot", () => {
  it("base name strips the lot", async () => {
    const { baseCustomerName, lotFromName } = await import("../shared/domain");
    expect(baseCustomerName("Jade Gibbons | Henagar")).toBe("Jade Gibbons");
    expect(lotFromName("Jade Gibbons | Henagar")).toBe("Henagar");
    expect(baseCustomerName("Ron Tate")).toBe("Ron Tate");
  });
});

describe("Moody and serial fallback", () => {
  it("spots the Moody lot", () => {
    expect(isMoodyLot("Moody")).toBe(true);
    expect(isMoodyLot("moody lot")).toBe(true);
    expect(isMoodyLot("Henagar")).toBe(false);
    expect(isMoodyLot(null)).toBe(false);
  });
  it("prices from the happy sheet serial when the job has none", () => {
    expect(pricingSerial("", sample)).toEqual({ serial: "ULBC-266321-1024-060323", fromPhoto: true });
    expect(pricingSerial("UCC-1-1232-1", sample)).toEqual({ serial: "UCC-1-1232-1", fromPhoto: false });
    // The plate wins over the driver's handwriting when the whole plate was read.
    expect(pricingSerial("", { ...sample, serialOnBuilding: "USUTX-229727-1024-050124", serialOnHappySheet: "USUTK-229727-1024-050124" }))
      .toEqual({ serial: "USUTX-229727-1024-050124", fromPhoto: true });
    // A job serial that doesn't read as a size falls back to the plate.
    expect(pricingSerial("229727", { ...sample, serialOnBuilding: "USUTX-229727-1024-050124" }).serial).toBe("USUTX-229727-1024-050124");
  });
});

describe("partly readable serials", () => {
  it("a cropped building serial that fits the contract isn't a mismatch", async () => {
    const { serialPartlyFits } = await import("../shared/photo-read");
    expect(serialPartlyFits("Plate shows 05397-1232-71923 (left edge cropped)", "UCLC-205397-1232-071923-RAR")).toBe(true);
    expect(serialPartlyFits("05397-1232-71999", "UCLC-205397-1232-071923-RAR")).toBe(false);
    expect(serialPartlyFits("1232", "UCLC-205397-1232-071923-RAR")).toBe(false); // too little read
  });
});

describe("repos have no happy sheet", () => {
  const read = {
    happySheetFound: false, serialOnHappySheet: null, serialOnBuilding: "ULBC-205405-1024-071923", customerName: null, topLineRaw: null, topLineLot: null,
    topLineJobType: null, topLineMiles: null, balanceDueOnSheet: null, noBalanceDue: null, paymentTypeOnSheet: null, sheetDate: null,
    customerSigned: null, driverName: null, repairsOrComments: null, unclear: "",
  } as PhotoRead;
  it("doesn't ask for one on a repo, but still checks the building serial", () => {
    const c = checkPhotoRead(read, { customerName: "Lillie Duncan", serial: "ULBC-205405-1024-071923", jobType: "repo", miles: 20 });
    expect(c.some((x) => /happy sheet/i.test(x.text) && !x.ok)).toBe(false);
    expect(c.some((x) => x.ok && /matches the job/.test(x.text))).toBe(true);
  });
  it("still wants one on a New delivery", () => {
    const c = checkPhotoRead(read, { customerName: "Ann", serial: "ULBC-205405-1024-071923", jobType: "new", miles: 20 });
    expect(c.some((x) => x.text === "No happy sheet found in the photos.")).toBe(true);
  });
});
