// Daily weather for the calendar, from the National Weather Service forecast.

export interface DayWeather {
  date: string;        // YYYY-MM-DD
  icon: string;        // emoji
  pop: number | null;  // chance of rain/snow, percent
  short: string;       // "Showers And Thunderstorms"
  high: number | null; // °F (daytime period)
  wind: string;        // "5 to 10 mph"
}

/** One small icon for a forecast, e.g. "Chance Showers And Thunderstorms" → ⛈️. */
export function weatherIcon(short: string, windSpeed = ""): string {
  const s = short.toLowerCase();
  const windMph = Math.max(0, ...(windSpeed.match(/\d+/g) ?? []).map(Number));
  if (/thunder|t-storm/.test(s)) return "⛈️";
  if (/snow|sleet|flurr|ice|freezing|wintry/.test(s)) return "🌨️";
  if (/rain|shower|drizzle/.test(s)) return "🌧️";
  if (/fog|haze|smoke/.test(s) && !/then/.test(s)) return "🌫️";
  if (/wind|breezy|blustery/.test(s) || windMph >= 20) return "💨";
  if (/partly/.test(s)) return "⛅";
  if (/cloud|overcast/.test(s)) return "☁️";
  if (/sun|clear|fair/.test(s)) return "☀️";
  return "🌤️";
}

/** Show the percent next to the icon when wet weather is a real possibility. */
export const showPop = (w: Pick<DayWeather, "icon" | "pop">) =>
  w.pop !== null && w.pop >= 20 && ["⛈️", "🌨️", "🌧️"].includes(w.icon) || (w.pop ?? 0) >= 40;

interface NwsPeriod { startTime: string; isDaytime: boolean; temperature: number; shortForecast: string; windSpeed: string; probabilityOfPrecipitation?: { value: number | null } }

/**
 * NWS 12-hour periods → one entry per date. Uses the daytime period (when hauls happen); if only the night is left
 * for a date (evening of today), uses that. The rain chance is the higher of day and night.
 */
export function daysFromPeriods(periods: NwsPeriod[]): DayWeather[] {
  const byDate = new Map<string, NwsPeriod[]>();
  for (const p of periods) {
    const d = p.startTime.slice(0, 10);
    byDate.set(d, [...(byDate.get(d) ?? []), p]);
  }
  return [...byDate.entries()].map(([date, ps]) => {
    const day = ps.find((p) => p.isDaytime) ?? ps[0]!;
    const pops = ps.map((p) => p.probabilityOfPrecipitation?.value).filter((v): v is number => typeof v === "number");
    return {
      date,
      icon: weatherIcon(day.shortForecast, day.windSpeed),
      pop: pops.length ? Math.max(...pops) : null,
      short: day.shortForecast,
      high: day.isDaytime ? day.temperature : null,
      wind: day.windSpeed,
    };
  });
}

/** Rounded point key (about 7 miles), so nearby jobs share one forecast. */
export const weatherKey = (lat: number, lng: number) => `${lat.toFixed(1)},${lng.toFixed(1)}`;
