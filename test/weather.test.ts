import { describe, expect, it } from "vitest";
import { daysFromPeriods, showPop, weatherIcon } from "../shared/weather";

describe("weather icons", () => {
  it.each([
    ["Mostly Sunny", "☀️"],
    ["Sunny", "☀️"],
    ["Partly Cloudy", "⛅"],
    ["Mostly Cloudy", "☁️"],
    ["Showers And Thunderstorms", "⛈️"],
    ["Chance Light Rain", "🌧️"],
    ["Rain And Snow Likely", "🌨️"],
    ["Patchy Fog", "🌫️"],
    ["Breezy", "💨"],
  ])("%s → %s", (s, icon) => expect(weatherIcon(s)).toBe(icon));
  it("calls strong wind windy", () => expect(weatherIcon("Sunny", "15 to 25 mph")).toBe("💨"));
});

describe("NWS periods to days", () => {
  const periods = [
    { startTime: "2026-12-03T06:00:00-06:00", isDaytime: true, temperature: 69, shortForecast: "Patchy Fog then Mostly Cloudy", windSpeed: "0 to 5 mph", probabilityOfPrecipitation: { value: 0 } },
    { startTime: "2026-12-03T18:00:00-06:00", isDaytime: false, temperature: 55, shortForecast: "Showers And Thunderstorms Likely", windSpeed: "5 mph", probabilityOfPrecipitation: { value: 72 } },
    { startTime: "2026-12-04T06:00:00-06:00", isDaytime: true, temperature: 74, shortForecast: "Showers And Thunderstorms", windSpeed: "5 to 10 mph", probabilityOfPrecipitation: { value: 96 } },
  ];
  it("one entry per date, daytime forecast, higher rain chance", () => {
    const d = daysFromPeriods(periods);
    expect(d).toHaveLength(2);
    expect(d[0]).toMatchObject({ date: "2026-12-03", icon: "☁️", pop: 72, high: 69 });
    expect(d[1]).toMatchObject({ date: "2026-12-04", icon: "⛈️", pop: 96 });
  });
  it("shows the percent only when wet weather is likely", () => {
    expect(showPop({ icon: "⛈️", pop: 96 })).toBe(true);
    expect(showPop({ icon: "☀️", pop: 0 })).toBe(false);
    expect(showPop({ icon: "🌧️", pop: 10 })).toBe(false);
  });
});
