import type { Weather } from "./forecast";
import type { Season } from "./seasons";
import type { CameraMode } from "../../components/cruise/cameraMode";
import { DEFAULTS, PRESETS, type Settings } from "../../components/cruise/settings";

/** A repeatable drive opened with ?debug&bench=<name> and an optional &preset=<id>. */
export interface BenchRoute {
  seed: number;
  hour: number;
  weather: Weather;
  season: Season;
  camera: CameraMode;
  preset: string;
  /** Speed the autopilot holds; 0 stays parked with the engine off. */
  kmh: number;
}

const base = { seed: 4242, hour: 12, weather: "clear", season: "summer", camera: "chase", preset: "ultra" } as const;

export const BENCH_ROUTES: Record<string, BenchRoute> = {
  parked: { ...base, kmh: 0 },
  forest: { ...base, kmh: 100 },
  highway: { ...base, kmh: 300 },
  night: { ...base, hour: 23, kmh: 140 },
  wet: { ...base, hour: 22, weather: "rain", kmh: 120 },
  dawn: { ...base, hour: 5.5, kmh: 120 },
  winter: { ...base, season: "winter", kmh: 100 },
};

export function benchRoute(search: string): BenchRoute | null {
  const params = new URLSearchParams(search);
  const name = params.get("bench");
  if (!name || !Object.hasOwn(BENCH_ROUTES, name)) return null;
  const route = BENCH_ROUTES[name];
  const preset = params.get("preset");
  return preset && PRESETS.some((p) => p.id === preset) ? { ...route, preset } : route;
}

export function benchSettings(route: BenchRoute): Settings {
  return {
    ...DEFAULTS,
    ...PRESETS.find((p) => p.id === route.preset)?.q,
    hour: route.hour,
    cycle: false,
    weather: route.weather,
    season: route.season,
    seasonCycle: false,
    camera: route.camera,
    autopilot: route.kmh > 0,
    gears: "auto",
  };
}

/** Fixed simulation step while a route runs, so frame pacing cannot change the drive. */
export const BENCH_DT = 1 / 60;

/** Frame-interval summary of what the timings ring holds (call once a capture ends; it allocates). */
export function benchReport(t: { intervalCount: number; intervals: Float32Array; percentile(p: number): number }) {
  const n = Math.min(t.intervalCount, t.intervals.length);
  let long = 0;
  for (let i = 0; i < n; i++) if (t.intervals[i] > 33.3) long++;
  return { frames: n, p50: t.percentile(0.5), p95: t.percentile(0.95), p99: t.percentile(0.99), longShare: n ? long / n : 0 };
}
