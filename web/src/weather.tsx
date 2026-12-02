import { useQuery } from "@tanstack/react-query";
import { showPop, weatherKey, type DayWeather } from "../../shared/weather";
import { api } from "./api";

export interface WeatherArea { lat: number; lng: number; label?: string; color?: string }

/** Forecasts for these areas (rounded to ~7 miles so nearby jobs share one), keyed by weatherKey. */
export function useWeather(areas: { lat: number; lng: number }[]) {
  const keys = [...new Set(areas.map((a) => weatherKey(a.lat, a.lng)))].sort().slice(0, 8);
  return useQuery({
    queryKey: ["weather", keys.join(";")],
    queryFn: () => api.get<Record<string, DayWeather[]>>(`/weather?p=${encodeURIComponent(keys.join(";"))}`).catch(() => ({} as Record<string, DayWeather[]>)),
    enabled: keys.length > 0,
    staleTime: 30 * 60_000,
  });
}

/** Middle of a set of points (the area a driver works in that day). */
export function centroid(pts: { lat: number; lng: number }[]): { lat: number; lng: number } | null {
  if (!pts.length) return null;
  return { lat: pts.reduce((t, p) => t + p.lat, 0) / pts.length, lng: pts.reduce((t, p) => t + p.lng, 0) / pts.length };
}

const SEVERITY = ["⛈️", "🌨️", "🌧️", "💨", "🌫️", "☁️", "⛅", "🌤️", "☀️"];

/**
 * One small weather icon for a date. With several areas (drivers in different places), shows the worst weather
 * of the day; the tooltip lists each area's forecast.
 */
export function WeatherBadge({ data, areas, date }: { data?: Record<string, DayWeather[]>; areas: WeatherArea[]; date: string }) {
  const found = areas
    .map((a) => ({ a, w: data?.[weatherKey(a.lat, a.lng)]?.find((d) => d.date === date) }))
    .filter((x): x is { a: WeatherArea; w: DayWeather } => !!x.w);
  if (!found.length) return null;
  const worst = [...found].sort((x, y) => SEVERITY.indexOf(x.w.icon) - SEVERITY.indexOf(y.w.icon) || (y.w.pop ?? 0) - (x.w.pop ?? 0))[0]!.w;
  const line = ({ a, w }: { a: WeatherArea; w: DayWeather }) =>
    `${a.label ? `${a.label}: ` : ""}${w.short}${w.high !== null ? `, high ${w.high}°` : ""}${w.pop !== null ? `, ${w.pop}% chance of rain` : ""}${w.wind ? `, wind ${w.wind}` : ""}`;
  const tip = found.map(line).join("\n");
  return (
    <span className="wx" title={tip} aria-label={tip}>
      {worst.icon}{showPop(worst) && <span className="wx-pop">{worst.pop}%</span>}
    </span>
  );
}
