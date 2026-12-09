import { describe, expect, it } from "vitest";
import { firstName, messageFor, toE164, validEmail } from "../worker/notify";
import { notifiesCustomer } from "../shared/domain";
import { parseImport } from "../shared/import";

describe("customer messages", () => {
  it("finds a first name", () => {
    expect(firstName("WILLIAM TEMPLES | Moody")).toBe("William");
    expect(firstName("Temples, William")).toBe("William");
    expect(firstName("")).toBe("");
  });
  it("normalizes US phones", () => {
    expect(toE164("(256) 555-0123")).toBe("+12565550123");
    expect(toE164("1-256-555-0123")).toBe("+12565550123");
    expect(toE164("555-0123")).toBeNull();
  });
  it("checks emails", () => {
    expect(validEmail("a@b.com")).toBe(true);
    expect(validEmail("nope")).toBe(false);
  });
  it("skips repos and INV hauls", () => {
    expect(notifiesCustomer("repo")).toBe(false);
    expect(notifiesCustomer("attempted_repo")).toBe(false);
    expect(notifiesCustomer("inv_haul")).toBe(false);
    expect(notifiesCustomer("new")).toBe(true);
    expect(notifiesCustomer("shop_build")).toBe(true);
  });
  it("uses Brett's wording and the delivery sheet", () => {
    const d = messageFor({ customer_name: "Rex Owens | Moody", job_type: "new" });
    expect(d.sms).toContain("This is Brett from Mid South Hauling! We received an order to deliver your building.");
    expect(d.sms).toContain("I just sent you a picture");
    expect(d.sms).toContain("Reply STOP");
    expect(d.mediaUrl).toContain("delivery-info.jpg");
    expect(d.sms.length).toBeLessThan(1600);
    for (const x of ["happy sheet", "40 blocks", "Blue House Rentals", "(844) 292-3330", "WE APPRECIATE YOUR BUSINESS"]) {
      expect(d.text).toContain(x);
      expect(d.html).toContain(x.replace("happy sheet", "happy sheet"));
    }
    const sb = messageFor({ customer_name: "Dana Hill | South Fulton", job_type: "shop_build" });
    expect(sb.sms).toContain("custom shop build");
    const pm = messageFor({ customer_name: "Ann Lee", job_type: "private_move" });
    expect(pm.mediaUrl).toBeNull();
    expect(pm.text).not.toContain("Blue House");
  });
  it("reads email from the import", () => {
    const { rows } = parseImport(JSON.stringify([{ customerName: "A B", email: "ab@example.com", jobType: "New" }]));
    expect(rows[0]!.email).toBe("ab@example.com");
  });
});
