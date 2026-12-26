import type { Season } from "./seasons";
import { mulberry32, smoothstep } from "./noise";

export type Weather = "changing" | "clear" | "haze" | "fog" | "rain";
export interface Forecast {
  cloud: number;
  rain: number;
  snow?: number;
  haze: number;
  wet: number;
  label: string;
}

export const FIXED_WEATHER: Record<Exclude<Weather, "changing">, Forecast> = {
  clear: { cloud: 0, rain: 0, haze: 0, wet: 0, label: "clear" },
  haze: { cloud: 0.35, rain: 0, haze: 0.083, wet: 0, label: "haze" },
  fog: { cloud: 0.7, rain: 0, haze: 1, wet: 0, label: "fog" },
  rain: { cloud: 1, rain: 1, haze: 0.442, wet: 1, label: "rain" },
};

const weatherPace = (roll: number) => 0.85 + roll * 0.5;
const cloudAt = (t: number) => t < 180 ? 0 : t < 360 ? smoothstep(180, 360, t) : t < 660 ? 1 : 1 - smoothstep(660, 900, t);

export function forecastPace(seed: number): number {
  return weatherPace(mulberry32(seed ^ 0x71ab9e)());
}

export function forecastCloud(seconds: number, pace: number): number {
  return cloudAt((Math.max(0, seconds) / pace) % 1260);
}

/** Seconds at the wheel, independent of the day/night clock or frame rate. */
export function forecast(seed: number, seconds: number): Forecast {
  const rand = mulberry32(seed ^ 0x71ab9e);
  const pace = weatherPace(rand());
  const peak = rand() < 0.5 ? 0.4 : 1;
  const t = (Math.max(0, seconds) / pace) % 1260;
  const blend = (a: number, b: number, start: number, end: number) => a + (b - a) * smoothstep(start, end, t);
  const cloud = cloudAt(t);
  const rain = t < 360 ? 0 : t < 480 ? blend(0, peak, 360, 480) : t < 660 ? peak : blend(peak, 0, 660, 780);
  const wet = t < 360 ? 0 : t < 780 ? blend(0, 0.7 + peak * 0.3, 360, 780) : blend(0.7 + peak * 0.3, 0, 780, 1260);
  const label = rain > 0.65 ? "heavy rain" : rain > 0.05 ? "light rain" : t >= 660 && cloud > 0.02 ? "clearing" : cloud > 0.05 ? "clouding over" : "clear";
  return { cloud, rain, haze: cloud * 0.08 + rain * 0.362, wet, label };
}

export function weatherAt(weather: Weather, seed: number, seconds: number, season: Season = "summer"): Forecast {
  const current = weather === "changing" ? forecast(seed, seconds) : FIXED_WEATHER[weather];
  return season === "winter" ? { ...current, snow: current.rain, rain: 0, wet: 0, haze: current.haze * (1 - current.rain * 0.55), label: current.label.replace("rain", "snow") } : current;
}

/** Multiplies the ground and tyre grip; standing water takes a little more away. */
export function wetGrip(wet: number, loose: boolean, standing = 0): number {
  const w = Math.max(0, Math.min(1, wet));
  return (1 - w * (loose ? 0.25 : 0.16)) * (1 - Math.max(0, Math.min(1, standing)) * 0.1);
}

export function roadPuddle(wet: number, x: number, z: number): number {
  const pool = Math.sin(x * 0.21 + Math.sin(z * 0.17)) * Math.sin(z * 0.31);
  return smoothstep(0.35, 0.8, pool) * smoothstep(0.35, 1, wet);
}

/** How the sky's cloud layer looks: the share covered, how thick it is and how dark underneath, 0-1. */
export interface CloudCover {
  coverage: number;
  density: number;
  darkness: number;
}

/** Scattered cumulus on a clear day, building with the cloud, and a heavy overcast in rain. */
export function cloudCover({ cloud, rain }: Pick<Forecast, "cloud" | "rain">, out: CloudCover = { coverage: 0, density: 0, darkness: 0 }): CloudCover {
  out.coverage = Math.min(1, 0.36 + 0.56 * cloud + 0.08 * rain);
  out.density = Math.min(1, 0.45 + 0.35 * cloud + 0.2 * rain);
  out.darkness = Math.min(1, 0.35 * cloud + 0.45 * rain);
  return out;
}
