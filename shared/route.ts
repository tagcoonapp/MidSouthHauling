// "Suggest schedule": pick the 2-3 pipeline jobs that make the shortest day for a driver, starting and ending at home.
import { lotFromName, matchLot, type JobType, type Lot } from "./domain";

export interface Pt { lat: number; lng: number }

/** Straight-line miles. */
export function crowMiles(a: Pt, b: Pt): number {
  const R = 3958.8, r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r, dLng = (b.lng - a.lng) * r;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
/** Rough road miles: back roads run about 30% longer than a straight line. */
export const ROAD_FACTOR = 1.3;
export const roadMiles = (a: Pt, b: Pt) => crowMiles(a, b) * ROAD_FACTOR;

export interface RouteJob {
  id: string;
  customerName: string;
  jobType: JobType;
  lat: number | null;
  lng: number | null;
  geoApprox?: boolean;
  createdAt?: string;
}

/** One job as a drive: where the building is picked up, and where it's dropped. */
export interface Leg {
  job: RouteJob;
  from: Pt;
  to: Pt;
  fromLabel: string;
  toLabel: string;
  /** Plain-words caveat, e.g. "pickup lot unknown". */
  note: string;
}

const nearestLot = (p: Pt, lots: Lot[]) => {
  let best: Lot | null = null, bd = Infinity;
  for (const l of lots) {
    if (l.lat === null || l.lng === null) continue;
    const d = crowMiles(p, { lat: l.lat, lng: l.lng });
    if (d < bd) { bd = d; best = l; }
  }
  return best;
};

/** Works out where a job starts and ends. Null if the job isn't on the map. */
export function legFor(job: RouteJob, lots: Lot[]): Leg | null {
  if (job.lat === null || job.lng === null) return null;
  const here: Pt = { lat: job.lat, lng: job.lng };
  const name = job.customerName.split("|")[0]!.trim();
  const lot = matchLot(lotFromName(job.customerName), lots);
  const lotPt = lot && lot.lat !== null && lot.lng !== null ? { lat: lot.lat, lng: lot.lng } : null;
  switch (job.jobType) {
    case "new": case "used": case "shop_build":
      // Pick the building up at its lot, then deliver it.
      return lotPt
        ? { job, from: lotPt, to: here, fromLabel: lot!.name, toLabel: name, note: "" }
        : { job, from: here, to: here, fromLabel: name, toLabel: name, note: "pickup lot unknown" };
    case "repo": {
      // Pick up at the customer and take it to the closest Premier lot (a guess until the driver says).
      const drop = nearestLot(here, lots);
      return drop
        ? { job, from: here, to: { lat: drop.lat!, lng: drop.lng! }, fromLabel: name, toLabel: `${drop.name} (closest lot)`, note: "" }
        : { job, from: here, to: here, fromLabel: name, toLabel: name, note: "drop lot unknown" };
    }
    default:
      // Attempted repo, INV haul (already placed at its lot), private move: a single stop.
      return { job, from: here, to: here, fromLabel: name, toLabel: name, note: "" };
  }
}

export interface DayPlan {
  legs: Leg[];
  /** Total days the jobs have waited (older contracts first). */
  ageDays?: number;
  /** What the plan was ranked by: miles minus credit for older contracts. */
  score?: number;
  /** Total estimated road miles, home to home. */
  miles: number;
  /** Miles hauling a building (counted inside miles). */
  loadedMiles: number;
}

/** Miles for doing these legs in this order, home → … → home. */
export function planMiles(home: Pt, legs: Leg[]): DayPlan {
  let miles = 0, loaded = 0, at = home;
  for (const l of legs) {
    miles += roadMiles(at, l.from);
    const haul = roadMiles(l.from, l.to);
    miles += haul; loaded += haul;
    at = l.to;
  }
  miles += roadMiles(at, home);
  return { legs, miles, loadedMiles: loaded };
}

function* permutations<T>(items: T[]): Generator<T[]> {
  if (items.length <= 1) { yield items; return; }
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const p of permutations(rest)) yield [items[i]!, ...p];
  }
}
function* combos<T>(items: T[], k: number, start = 0, acc: T[] = []): Generator<T[]> {
  if (acc.length === k) { yield acc; return; }
  for (let i = start; i < items.length; i++) yield* combos(items, k, i + 1, [...acc, items[i]!]);
}

/** Whole days since the job was added. */
export function jobAgeDays(j: RouteJob, now = Date.now()): number {
  return j.createdAt ? Math.max(0, Math.floor((now - Date.parse(j.createdAt)) / 86_400_000)) : 0;
}

/**
 * How much a day of waiting is worth, in miles. Balanced: a job that's waited 20 days more than another
 * is worth about 60 extra miles of driving. "fuel" ignores age; "oldest" leans hard on it.
 */
export const AGE_WEIGHT = { fuel: 0, balanced: 3, oldest: 10 } as const;
export type SuggestPriority = keyof typeof AGE_WEIGHT;

/**
 * The best days for a driver: every set of `stops` jobs (from the candidates), each in its shortest order,
 * ranked by miles minus credit for how long the jobs have waited. Returns the top `limit` plans.
 */
export function suggestDay(home: Pt, jobs: RouteJob[], lots: Lot[], stops: number, limit = 3, priority: SuggestPriority = "balanced", now = Date.now()): DayPlan[] {
  const legs = jobs.map((j) => legFor(j, lots)).filter((l): l is Leg => !!l);
  const dist = (l: Leg) => Math.min(crowMiles(home, l.from), crowMiles(home, l.to));
  // Candidates: the closest jobs plus the oldest ones (so an old contract a bit farther out still gets a look).
  const closest = [...legs].sort((a, b) => dist(a) - dist(b)).slice(0, 14);
  const oldest = priority === "fuel" ? [] : [...legs].sort((a, b) => jobAgeDays(b.job, now) - jobAgeDays(a.job, now)).filter((l) => dist(l) < 200).slice(0, 8);
  const near = [...new Map([...closest, ...oldest].map((l) => [l.job.id, l])).values()];
  const k = Math.min(stops, near.length);
  if (k === 0) return [];
  const w = AGE_WEIGHT[priority];
  const best: DayPlan[] = [];
  for (const set of combos(near, k)) {
    let top: DayPlan | null = null;
    for (const order of permutations(set)) {
      const p = planMiles(home, order);
      if (!top || p.miles < top.miles) top = p;
    }
    const ageDays = set.reduce((t, l) => t + jobAgeDays(l.job, now), 0);
    best.push({ ...top!, ageDays, score: top!.miles - w * ageDays });
  }
  return best.sort((a, b) => a.score! - b.score!).slice(0, limit);
}
