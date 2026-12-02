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

/** Miles between two points: real road miles when a road table is loaded, else the estimate above. */
export type DistFn = (a: Pt, b: Pt) => number;
export const ptKey = (p: Pt) => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;
/** Builds a DistFn from a road distance table (miles[i][j] between points[i] and points[j]). */
export function tableDist(points: Pt[], miles: (number | null)[][]): DistFn {
  const idx = new Map(points.map((p, i) => [ptKey(p), i]));
  return (a, b) => {
    const i = idx.get(ptKey(a)), j = idx.get(ptKey(b));
    const m = i !== undefined && j !== undefined ? miles[i]?.[j] : null;
    return typeof m === "number" ? m : roadMiles(a, b);
  };
}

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
  /** Repos: lots it could be dropped at. The plan picks the one that fits the rest of the day best. */
  dropOptions?: { pt: Pt; label: string }[];
}

/** The lots nearest a point (with a location), closest first. */
function nearestLots(p: Pt, lots: Lot[], n: number, maxMiles: number): Lot[] {
  return lots
    .filter((l) => l.lat !== null && l.lng !== null)
    .map((l) => ({ l, d: crowMiles(p, { lat: l.lat!, lng: l.lng! }) }))
    .filter((x) => x.d <= maxMiles)
    .sort((a, b) => a.d - b.d)
    .slice(0, n)
    .map((x) => x.l);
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
      // Pick up at the customer, drop at a lot. Which lot is the driver's call; for planning, the day's route picks
      // whichever nearby lot adds the fewest miles toward the next stop (or home). Starts as the closest one.
      const options = nearestLots(here, lots, 8, 75);
      const drop = options[0] ?? nearestLot(here, lots);
      return drop
        ? {
            job, from: here, to: { lat: drop.lat!, lng: drop.lng! }, fromLabel: name, toLabel: `${drop.name} (suggested, driver's choice)`, note: "",
            dropOptions: (options.length ? options : [drop]).map((l) => ({ pt: { lat: l.lat!, lng: l.lng! }, label: `${l.name} (suggested, driver's choice)` })),
          }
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
/**
 * Miles for doing these legs in this order, home → … → home. A repo's drop lot is chosen here: the nearby lot that
 * makes (customer → lot → next stop) shortest, where the next stop is the next job's pickup or home.
 * The returned legs have the chosen drop filled in.
 */
export function planMiles(home: Pt, legs: Leg[], dist: DistFn = roadMiles): DayPlan {
  let miles = 0, loaded = 0, at = home;
  const out: Leg[] = [];
  legs.forEach((l, i) => {
    let leg = l;
    if (l.dropOptions && l.dropOptions.length > 1) {
      const next = legs[i + 1]?.from ?? home;
      let best = l.dropOptions[0]!, bestCost = Infinity;
      for (const o of l.dropOptions) {
        const cost = dist(l.from, o.pt) + dist(o.pt, next);
        if (cost < bestCost) { bestCost = cost; best = o; }
      }
      leg = { ...l, to: best.pt, toLabel: best.label };
    }
    miles += dist(at, leg.from);
    const haul = dist(leg.from, leg.to);
    miles += haul; loaded += haul;
    at = leg.to;
    out.push(leg);
  });
  miles += dist(at, home);
  return { legs: out, miles, loadedMiles: loaded };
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
/** The jobs Suggest will consider for this driver (closest plus oldest), so the road table can be fetched for them. */
export function suggestCandidates(home: Pt, jobs: RouteJob[], lots: Lot[], priority: SuggestPriority = "balanced", now = Date.now()): Leg[] {
  const legs = jobs.map((j) => legFor(j, lots)).filter((l): l is Leg => !!l);
  const dist = (l: Leg) => Math.min(crowMiles(home, l.from), crowMiles(home, l.to));
  const closest = [...legs].sort((a, b) => dist(a) - dist(b)).slice(0, 14);
  const oldest = priority === "fuel" ? [] : [...legs].sort((a, b) => jobAgeDays(b.job, now) - jobAgeDays(a.job, now)).filter((l) => dist(l) < 200).slice(0, 8);
  return [...new Map([...closest, ...oldest].map((l) => [l.job.id, l])).values()];
}

export function suggestDay(home: Pt, jobs: RouteJob[], lots: Lot[], stops: number, limit = 3, priority: SuggestPriority = "balanced", now = Date.now(), roadDist: DistFn = roadMiles): DayPlan[] {
  // Candidates: the closest jobs plus the oldest ones (so an old contract a bit farther out still gets a look).
  const near = suggestCandidates(home, jobs, lots, priority, now);
  const k = Math.min(stops, near.length);
  if (k === 0) return [];
  const w = AGE_WEIGHT[priority];
  const best: DayPlan[] = [];
  for (const set of combos(near, k)) {
    let top: DayPlan | null = null;
    for (const order of permutations(set)) {
      const p = planMiles(home, order, roadDist);
      if (!top || p.miles < top.miles) top = p;
    }
    const ageDays = set.reduce((t, l) => t + jobAgeDays(l.job, now), 0);
    best.push({ ...top!, ageDays, score: top!.miles - w * ageDays });
  }
  return best.sort((a, b) => a.score! - b.score!).slice(0, limit);
}
