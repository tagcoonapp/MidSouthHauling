import { Hono } from "hono";
import { requirePermission } from "../auth";
import type { AppEnv } from "../env";

// Real driving routes for the day map, from the free OSRM router (OpenStreetMap roads, no key).
// Answers are cached at Cloudflare for a week so the same day doesn't ask twice.
export const routeRoutes = new Hono<AppEnv>();
routeRoutes.use("*", requirePermission("viewPipeline"));

const OSRM = "https://router.project-osrm.org/route/v1/driving/";
const MAX_POINTS = 25;

export interface RoadLeg { miles: number; coords: [number, number][] }

/** GET /api/route?c=lng,lat;lng,lat;... → { ok, legs: [{ miles, coords }] } (one leg between each pair of points). */
routeRoutes.get("/", async (c) => {
  const raw = c.req.query("c") ?? "";
  const pts = raw.split(";").map((p) => p.split(",").map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite));
  if (pts.length < 2 || pts.length > MAX_POINTS || pts.some(([lng, lat]) => Math.abs(lat!) > 90 || Math.abs(lng!) > 180)) {
    return c.json({ ok: false, error: "Bad points." }, 400);
  }
  const coords = pts.map(([lng, lat]) => `${lng!.toFixed(5)},${lat!.toFixed(5)}`).join(";");
  const url = `${OSRM}${coords}?overview=false&steps=true&geometries=geojson`;
  const cache = (caches as unknown as { default: Cache }).default;
  const key = new Request(`https://route-cache.internal/${coords}`);
  const hit = await cache.match(key).catch(() => undefined);
  if (hit) return new Response(hit.body, { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  try {
    const res = await fetch(url, { headers: { "user-agent": "hauling-scheduler/1.0" }, signal: AbortSignal.timeout(12_000) });
    if (!res.ok) return c.json({ ok: false, error: `Router said ${res.status}` });
    const d = (await res.json()) as { code: string; routes?: { legs: { distance: number; steps: { geometry: { coordinates: [number, number][] } }[] }[] }[] };
    if (d.code !== "Ok" || !d.routes?.[0]) return c.json({ ok: false, error: "No road route found." });
    const legs: RoadLeg[] = d.routes[0].legs.map((l) => {
      const line: [number, number][] = [];
      for (const s of l.steps) for (const p of s.geometry.coordinates) {
        const last = line[line.length - 1];
        if (!last || last[0] !== p[0] || last[1] !== p[1]) line.push([Math.round(p[0] * 1e5) / 1e5, Math.round(p[1] * 1e5) / 1e5]);
      }
      return { miles: Math.round((l.distance / 1609.344) * 10) / 10, coords: line };
    });
    const body = JSON.stringify({ ok: true, legs });
    c.executionCtx.waitUntil(cache.put(key, new Response(body, { headers: { "content-type": "application/json", "cache-control": "public, max-age=604800" } })).catch(() => {}));
    return new Response(body, { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch {
    return c.json({ ok: false, error: "Road router didn't answer." });
  }
});

/**
 * GET /api/route/table?c=lng,lat;... → { ok, miles: number[][] } road miles between every pair of points (up to 60).
 * Used by Suggest and Fuel-efficient order to compare real road miles.
 */
routeRoutes.get("/table", async (c) => {
  const pts = (c.req.query("c") ?? "").split(";").map((p) => p.split(",").map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite));
  if (pts.length < 2 || pts.length > 60) return c.json({ ok: false, error: "Bad points." }, 400);
  const coords = pts.map(([lng, lat]) => `${lng!.toFixed(5)},${lat!.toFixed(5)}`).join(";");
  const cache = (caches as unknown as { default: Cache }).default;
  const key = new Request(`https://route-cache.internal/table/${coords}`);
  const hit = await cache.match(key).catch(() => undefined);
  if (hit) return new Response(hit.body, { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  try {
    const res = await fetch(`https://router.project-osrm.org/table/v1/driving/${coords}?annotations=distance`, { headers: { "user-agent": "hauling-scheduler/1.0" }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return c.json({ ok: false, error: `Router said ${res.status}` });
    const d = (await res.json()) as { code: string; distances?: (number | null)[][] };
    if (d.code !== "Ok" || !d.distances) return c.json({ ok: false, error: "No road distances." });
    const miles = d.distances.map((row) => row.map((m) => (m === null ? null : Math.round((m / 1609.344) * 10) / 10)));
    const body = JSON.stringify({ ok: true, miles });
    c.executionCtx.waitUntil(cache.put(key, new Response(body, { headers: { "content-type": "application/json", "cache-control": "public, max-age=604800" } })).catch(() => {}));
    return new Response(body, { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  } catch {
    return c.json({ ok: false, error: "Road router didn't answer." });
  }
});
