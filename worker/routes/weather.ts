import { Hono } from "hono";
import { daysFromPeriods, weatherKey, type DayWeather } from "../../shared/weather";
import type { AppEnv } from "../env";

// Daily forecasts from the National Weather Service (free, no key; they ask for a User-Agent).
export const weatherRoutes = new Hono<AppEnv>();

const UA = { "user-agent": "hauling-scheduler (weather for driver schedules)", accept: "application/geo+json" };
const cache = () => (caches as unknown as { default: Cache }).default;

async function cachedJson<T>(key: string, maxAge: number, load: () => Promise<T | null>): Promise<T | null> {
  const req = new Request(`https://weather-cache.internal/${key}`);
  const hit = await cache().match(req).catch(() => undefined);
  if (hit) return (await hit.json()) as T;
  const val = await load();
  if (val !== null) await cache().put(req, new Response(JSON.stringify(val), { headers: { "content-type": "application/json", "cache-control": `public, max-age=${maxAge}` } })).catch(() => {});
  return val;
}

async function forecastFor(lat: number, lng: number): Promise<DayWeather[] | null> {
  // The point → forecast-grid lookup never changes; keep it a week. The forecast itself, an hour.
  const url = await cachedJson<string>(`point/${weatherKey(lat, lng)}`, 604800, async () => {
    const r = await fetch(`https://api.weather.gov/points/${lat.toFixed(4)},${lng.toFixed(4)}`, { headers: UA, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    return ((await r.json()) as { properties?: { forecast?: string } }).properties?.forecast ?? null;
  });
  if (!url) return null;
  return cachedJson<DayWeather[]>(`fc/${url.replace(/^https:\/\/api\.weather\.gov\//, "")}`, 3600, async () => {
    const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(8000) });
    if (!r.ok) return null;
    const d = (await r.json()) as { properties?: { periods?: Parameters<typeof daysFromPeriods>[0] } };
    return d.properties?.periods ? daysFromPeriods(d.properties.periods) : null;
  });
}

/** GET /api/weather?p=lat,lng;lat,lng → { "34.0,-86.0": [DayWeather...], ... } (up to 8 areas). */
weatherRoutes.get("/", async (c) => {
  const pts = (c.req.query("p") ?? "").split(";").map((s) => s.split(",").map(Number))
    .filter((p) => p.length === 2 && p.every(Number.isFinite) && Math.abs(p[0]!) <= 90 && Math.abs(p[1]!) <= 180).slice(0, 8);
  const out: Record<string, DayWeather[]> = {};
  await Promise.all(pts.map(async ([lat, lng]) => {
    const f = await forecastFor(lat!, lng!).catch(() => null);
    if (f) out[weatherKey(lat!, lng!)] = f;
  }));
  return c.json(out, 200, { "cache-control": "private, max-age=600" });
});
