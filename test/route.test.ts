import { describe, expect, it } from "vitest";
import type { Lot } from "../shared/domain";
import { crowMiles, legFor, planMiles, suggestDay, type RouteJob } from "../shared/route";

const weaver = { lat: 33.7515, lng: -85.8116 };
const lots: Lot[] = [
  { id: "1", name: "Premier of Glencoe AL", address: "", phone: "", lat: 33.960913, lng: -85.93785, aliases: "Glencoe" },
  { id: "2", name: "Modern Living", address: "", phone: "", lat: 33.5725, lng: -86.5189, aliases: "Moody" },
];
const job = (id: string, lat: number, lng: number, jobType: RouteJob["jobType"] = "used", lot = "Glencoe"): RouteJob =>
  ({ id, customerName: `${id} | ${lot}`, jobType, lat, lng });

describe("route planning", () => {
  it("measures miles", () => {
    expect(crowMiles(weaver, { lat: 34.2201, lng: -85.6072 })).toBeGreaterThan(30);
    expect(crowMiles(weaver, { lat: 34.2201, lng: -85.6072 })).toBeLessThan(40);
  });
  it("a sale is picked up at its lot and delivered to the customer", () => {
    const l = legFor(job("Ann", 33.9, -85.7), lots)!;
    expect(l.fromLabel).toBe("Premier of Glencoe AL");
    expect(l.toLabel).toBe("Ann");
  });
  it("a repo goes from the customer to the closest lot", () => {
    const l = legFor({ id: "r", customerName: "Bo Repo", jobType: "repo", lat: 33.6, lng: -86.4 }, lots)!;
    expect(l.fromLabel).toBe("Bo Repo");
    expect(l.toLabel).toContain("Modern Living");
  });
  it("skips jobs that aren't on the map", () => {
    expect(legFor({ id: "x", customerName: "X", jobType: "new", lat: null, lng: null }, lots)).toBeNull();
  });
  it("picks the nearby jobs over far ones, in a sensible order", () => {
    const jobs = [job("Near1", 33.85, -85.8), job("Near2", 33.8, -85.75), job("Far", 35.5, -88.5), job("Near3", 33.9, -85.85)];
    const [best] = suggestDay(weaver, jobs, lots, 3);
    expect(best!.legs.map((l) => l.job.id).sort()).toEqual(["Near1", "Near2", "Near3"]);
    // Best order is never worse than the given order.
    const given = planMiles(weaver, best!.legs.map((l) => legFor(l.job, lots)!));
    expect(best!.miles).toBeLessThanOrEqual(given.miles + 1e-9);
  });
  it("prefers older contracts when the extra driving is small, but not a long detour", () => {
    const now = Date.parse("2026-12-01T12:00:00Z");
    const ago = (d: number) => new Date(now - d * 86_400_000).toISOString();
    const close = { ...job("CloseNew", 33.80, -85.80), createdAt: ago(1) };
    const bitFarOld = { ...job("BitFarOld", 33.95, -85.75), createdAt: ago(40) };
    const veryFarOld = { ...job("VeryFarOld", 35.9, -88.9), createdAt: ago(45) };
    const fuel = suggestDay(weaver, [close, bitFarOld, veryFarOld], lots, 1, 3, "fuel", now)[0]!;
    const bal = suggestDay(weaver, [close, bitFarOld, veryFarOld], lots, 1, 3, "balanced", now)[0]!;
    expect(fuel.legs[0]!.job.id).toBe("CloseNew");
    expect(bal.legs[0]!.job.id).toBe("BitFarOld");
    expect(bal.legs[0]!.job.id).not.toBe("VeryFarOld");
  });
  it("returns fewer stops when there aren't enough jobs", () => {
    expect(suggestDay(weaver, [job("Only", 33.85, -85.8)], lots, 3)[0]!.legs).toHaveLength(1);
    expect(suggestDay(weaver, [], lots, 3)).toEqual([]);
  });
});

describe("repo drop lot", () => {
  it("drops at the lot that suits the rest of the day, not just the closest to the customer", () => {
    const home = { lat: 34.2201, lng: -85.6072 }; // Cedar Bluff
    const lotsHere: Lot[] = [
      { id: "b", name: "Birmingham-ish lot", address: "", phone: "", lat: 33.70, lng: -86.75, aliases: "" },
      { id: "g", name: "Glencoe lot", address: "", phone: "", lat: 33.9609, lng: -85.9379, aliases: "Glencoe" },
    ];
    // Repo customer between the two lots, slightly closer to the Birmingham one.
    const repo: RouteJob = { id: "r", customerName: "Rita Repo", jobType: "repo", lat: 33.84, lng: -86.38 };
    const plan = planMiles(home, [legFor(repo, lotsHere)!]);
    expect(plan.legs[0]!.toLabel).toContain("Glencoe");
    expect(plan.legs[0]!.toLabel).toContain("driver's choice");
  });
});
