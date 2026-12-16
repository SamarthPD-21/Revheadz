import type { Weather } from "./forecast";
import type { Season } from "./seasons";
import type { CameraMode } from "../../components/cruise/cameraMode";

/** A repeatable drive: same road, light, weather, camera and speed every run. Opened with ?debug&bench=<name>. */
export interface BenchRoute {
  seed: number;
  hour: number;
  weather: Weather;
  season: Season;
  camera: CameraMode;
  /** Speed the autopilot holds; 0 stays parked with the engine off. */
  kmh: number;
}

const base = { seed: 4242, hour: 12, weather: "clear", season: "summer", camera: "chase" } as const;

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
  const name = new URLSearchParams(search).get("bench");
  return name && Object.hasOwn(BENCH_ROUTES, name) ? BENCH_ROUTES[name] : null;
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
