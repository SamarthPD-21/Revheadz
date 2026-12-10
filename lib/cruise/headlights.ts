import type { Forecast } from "./forecast";

export type Headlights = "auto" | "on" | "off";
export type Beam = "low" | "high";

export function headlightsOn(mode: Headlights, elevation: number, weather: Forecast, ignition: boolean): boolean {
  return ignition && mode !== "off" && (mode === "on" || elevation <= 3 || weather.rain > 0.02 || (weather.snow ?? 0) > 0.02 || weather.haze >= 0.5);
}

export function toggleHeadlights(mode: Headlights, elevation: number, weather: Forecast): Headlights {
  return headlightsOn(mode, elevation, weather, true) ? "off" : "on";
}

export function moonPhase(seed: number): number {
  let n = (seed ^ 0x5bd1e995) >>> 0;
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296 * Math.PI * 2;
}
