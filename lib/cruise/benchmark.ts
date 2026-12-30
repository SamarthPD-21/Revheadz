import type { Weather } from "./forecast";
import type { Season } from "./seasons";
import type { CameraMode } from "../../components/cruise/cameraMode";
import { DEFAULTS, PRESETS, type Settings } from "../../components/cruise/settings";
import { FRAME_CEILING_MS, GPU_BUDGET_MS } from "./graphicsQuality";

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
  /** Where along the road the drive begins, m; the usual start where not given. */
  startS?: number;
  /** A resolution held in place of the preset's own (?scale=). */
  scale?: Settings["scale"];
  /** Effects switched off, to measure what each one costs (?off=a,b). */
  off?: readonly BenchFeature[];
  /** Effects switched back on for a paired comparison (?on=a,b). */
  on?: readonly BenchFeature[];
}

const OFF = {
  bloom: { bloom: false },
  clouds: { clouds: false },
  shadows: { shadows: "off" },
  shake: { shake: false },
  surfaceDetail: { surfaceDetail: "off" },
  planarReflections: { planarReflections: "off" },
  volumetrics: { volumetrics: "off" },
  colorGrade: { colorGrade: "off" },
  motionBlur: { motionBlur: "off" },
} satisfies Record<string, Partial<Settings>>;
export type BenchFeature = keyof typeof OFF;
export const BENCH_FEATURES = Object.keys(OFF) as BenchFeature[];
const ON = {
  bloom: { bloom: true },
  clouds: { clouds: true },
  shadows: { shadows: "on" },
  shake: { shake: true },
  surfaceDetail: { surfaceDetail: "auto" },
  planarReflections: { planarReflections: "auto" },
  volumetrics: { volumetrics: "auto" },
  colorGrade: { colorGrade: "auto" },
  motionBlur: { motionBlur: "auto" },
} satisfies Record<string, Partial<Settings>>;
const SCALES: readonly Settings["scale"][] = ["auto", "50", "75", "100", "150"];

const base = { seed: 4242, hour: 12, weather: "clear", season: "summer", camera: "chase", preset: "ultra" } as const;

export const BENCH_ROUTES: Record<string, BenchRoute> = {
  parked: { ...base, kmh: 0 },
  forest: { ...base, kmh: 100 },
  highway: { ...base, kmh: 300 },
  night: { ...base, hour: 23, kmh: 140 },
  wet: { ...base, hour: 22, weather: "rain", kmh: 120 },
  dawn: { ...base, hour: 5.5, kmh: 120 },
  winter: { ...base, season: "winter", kmh: 100 },
  fog: { ...base, hour: 9, weather: "fog", kmh: 90, startS: 2000 },
  water: { ...base, hour: 16, kmh: 60, startS: 3460 },
  wetbend: { ...base, hour: 17, weather: "rain", kmh: 80, startS: 4960 },
  sunset: { ...base, hour: 19, kmh: 100, startS: 2000 },
};
/** The routes every graphics comparison captures. */
export const BASELINE_ROUTES = ["parked", "forest", "highway", "night", "dawn", "wetbend", "water", "fog", "winter"] as const;

export function benchRoute(search: string): BenchRoute | null {
  const params = new URLSearchParams(search);
  const name = params.get("bench");
  if (!name || !Object.hasOwn(BENCH_ROUTES, name)) return null;
  const route = { ...BENCH_ROUTES[name] };
  const preset = params.get("preset");
  if (preset && PRESETS.some((p) => p.id === preset)) route.preset = preset;
  const scale = SCALES.find((s) => s === params.get("scale"));
  if (scale) route.scale = scale;
  const off = (params.get("off") ?? "").split(",").filter((f): f is BenchFeature => Object.hasOwn(OFF, f));
  if (off.length) route.off = off;
  const on = (params.get("on") ?? "").split(",").filter((f): f is BenchFeature => Object.hasOwn(ON, f));
  if (on.length) route.on = on;
  return route;
}

export function benchSettings(route: BenchRoute): Settings {
  const settings: Settings = {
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
  if (route.scale) settings.scale = route.scale;
  for (const feature of route.off ?? []) Object.assign(settings, OFF[feature]);
  const preset = PRESETS.find((p) => p.id === route.preset)?.q;
  for (const feature of route.on ?? []) {
    if (feature === "shadows") settings.shadows = preset?.shadows !== "off" ? preset?.shadows ?? "on" : "on";
    else Object.assign(settings, ON[feature]);
  }
  return settings;
}

/** Fixed simulation step while a route runs, so frame pacing cannot change the drive. */
export const BENCH_DT = 1 / 60;

type GpuCapture = {
  count: number;
  disjoint: number;
  mean(): number | null;
  percentile(p: number, captured?: boolean): number | null;
  samplesOf?(captured: boolean): number;
};
type Capture = {
  intervalCount: number;
  intervals: Float32Array;
  percentile(p: number): number;
  scaleCount: number;
  scales: Float32Array;
};

/** Share of the captured frames drawn at each resolution. */
function scaleShares(scales: Float32Array, count: number) {
  const n = Math.min(count, scales.length);
  const shares: Record<string, number> = {};
  for (let i = 0; i < n; i++) {
    const key = scales[i].toFixed(2);
    shares[key] = (shares[key] ?? 0) + 1;
  }
  for (const key in shares) shares[key] /= n;
  return shares;
}

/** Summary of what a capture holds (call once it ends; it allocates). `gpu` is null where the GPU cannot be timed. */
export function benchReport(t: Capture, gpu: GpuCapture | null = null) {
  const n = Math.min(t.intervalCount, t.intervals.length);
  let long = 0;
  for (let i = 0; i < n; i++) if (t.intervals[i] > 33.3) long++;
  const frames = (captured: boolean) => ({ samples: gpu!.samplesOf!(captured), p50: gpu!.percentile(0.5, captured), p95: gpu!.percentile(0.95, captured) });
  return {
    frames: n, p50: t.percentile(0.5), p95: t.percentile(0.95), p99: t.percentile(0.99), longShare: n ? long / n : 0,
    gpu: gpu && { samples: gpu.count, disjoint: gpu.disjoint, mean: gpu.mean(), p50: gpu.percentile(0.5), p95: gpu.percentile(0.95) },
    /** GPU time of the frames that redrew a reflection, apart from the rest. */
    gpuByCapture: gpu?.samplesOf ? { captured: frames(true), steady: frames(false) } : null,
    scales: scaleShares(t.scales, t.scaleCount),
    budget: { frameMs: FRAME_CEILING_MS, gpuMs: GPU_BUDGET_MS },
  };
}
