import type { CameraMode, Graphics, Weather } from "./scene";
import type { Season } from "../../lib/cruise/seasons";
import { RANGES } from "./world";
import { cameraModeOf } from "./cameraMode";
import { resolveQuality, type FeatureChoice } from "../../lib/cruise/graphicsQuality";

/** Everything the cruise screen remembers between visits. */
export interface Settings {
  headlights: import("../../lib/cruise/headlights").Headlights;
  beam: import("../../lib/cruise/headlights").Beam;
  hour: number;
  /** Let the day go by: an hour every minute. */
  cycle: boolean;
  weather: Weather;
  season: Season;
  seasonCycle: boolean;
  camera: CameraMode;
  autopilot: boolean;
  /** Who changes gear: you (E / Q), or the car. */
  gears: "manual" | "auto";
  /** Frames a second to aim for ("max": as fast as the screen refreshes). */
  fps: "60" | "90" | "120" | "max";
  /** Driver aids: "as built" uses the car's own factory ABS / TC / ESC; otherwise the three are set separately below. */
  aidsAsBuilt: boolean;
  aids: { abs: boolean; tc: boolean; esc: boolean };
  /** Phones: steer with the on-screen pads, or by turning the phone like a wheel. */
  steering: "buttons" | "tilt";
  controllerRumble: boolean;

  // display and graphics
  /** Lower the picture resolution under load, then recover slowly. */
  adaptiveResolution: boolean;
  /** Upper resolution limit, as a share of the screen (in %). */
  scale: "auto" | "50" | "75" | "100" | "150";
  /** How far out the world is built. */
  distance: keyof typeof RANGES;
  /** How thickly the land is planted. */
  vegetation: "low" | "medium" | "high";
  shadows: "off" | "on" | "high";
  /** Glow round lights at night and in the rain. */
  toneMapping: "neutral" | "aces";
  bloom: boolean;
  clouds: boolean;
  surfaceDetail: FeatureChoice;
  planarReflections: FeatureChoice;
  volumetrics: FeatureChoice;
  colorGrade: FeatureChoice;
  /** Field of view, degrees. */
  fov: number;
  shake: boolean;
  /** Streaks from the camera's and the car's movement, on the higher presets. */
  motionBlur: "auto" | "off";
  /** Frames a second in the corner. */
  showFps: boolean;

  // sound, 0-1
  engineVolume: number;
  worldVolume: number;
}

export const DEFAULTS: Settings = {
  headlights: "auto",
  beam: "low",
  hour: 18.85,
  cycle: true,
  weather: "changing",
  season: "summer",
  seasonCycle: false,
  camera: "chase",
  autopilot: false,
  gears: "auto",
  fps: "60",
  aidsAsBuilt: true,
  aids: { abs: true, tc: true, esc: true },
  steering: "buttons",
  controllerRumble: true,
  adaptiveResolution: true,
  scale: "auto",
  distance: "medium",
  vegetation: "high",
  shadows: "on",
  toneMapping: "neutral",
  bloom: true,
  clouds: true,
  surfaceDetail: "auto",
  planarReflections: "auto",
  volumetrics: "auto",
  colorGrade: "auto",
  fov: 60,
  shake: true,
  motionBlur: "auto",
  showFps: false,
  engineVolume: 0.8,
  worldVolume: 0.8,
};

type Quality = Pick<Settings, "scale" | "distance" | "vegetation" | "shadows" | "bloom" | "clouds">;

/** One click for the lot, from easy on a laptop to everything out to the horizon. */
export const PRESETS: { id: string; label: string; title: string; q: Quality }[] = [
  { id: "low", label: "Low", title: "Textured scenery and distant trees, without realtime shadows or glow", q: { scale: "75", distance: "near", vegetation: "low", shadows: "off", bloom: false, clouds: true } },
  { id: "medium", label: "Medium", title: "The standard view", q: { scale: "auto", distance: "medium", vegetation: "high", shadows: "on", bloom: true, clouds: true } },
  { id: "high", label: "High", title: "Further view with lighter distant foliage", q: { scale: "auto", distance: "far", vegetation: "high", shadows: "on", bloom: true, clouds: true } },
  { id: "ultra", label: "Ultra", title: "Everything out to the horizon, with finer shadows: for a strong graphics card", q: { scale: "100", distance: "extreme", vegetation: "high", shadows: "high", bloom: true, clouds: true } },
];

const FEATURES = ["surfaceDetail", "planarReflections", "volumetrics", "colorGrade"] as const;
const AUTO_FEATURES: Pick<Settings, (typeof FEATURES)[number]> = { surfaceDetail: "auto", planarReflections: "auto", volumetrics: "auto", colorGrade: "auto" };
const SCALE_VALUES: readonly Settings["scale"][] = ["auto", "50", "75", "100", "150"];
const FPS_VALUES: readonly Settings["fps"][] = ["60", "90", "120", "max"];
const WEATHER_VALUES: readonly Settings["weather"][] = ["changing", "clear", "haze", "fog", "rain"];
const SEASON_VALUES: readonly Settings["season"][] = ["spring", "summer", "autumn", "winter"];
const BOOLEAN_KEYS = [
  "cycle", "seasonCycle", "autopilot", "aidsAsBuilt", "controllerRumble", "adaptiveResolution",
  "bloom", "clouds", "shake", "showFps",
] as const;

/** What picking a preset changes: its quality choices, with every feature back on automatic. */
export function presetPatch(id: string): Partial<Settings> {
  return { ...PRESETS.find((p) => p.id === id)?.q, ...AUTO_FEATURES };
}

/** Saved settings over the defaults; unknown keys are kept for whatever wrote them. */
export function restoreSettings(value: unknown): Settings {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return DEFAULTS;
  const saved = { ...value } as Partial<Settings> & { autoGears?: boolean };
  // the old on/off "auto gears" switch becomes the gearbox choice
  if (!saved.gears && saved.autoGears !== undefined) saved.gears = saved.autoGears ? "auto" : "manual";
  delete saved.autoGears;
  // the blur used to go off with the camera shake, so keep it off for those who turned that off
  if (saved.motionBlur === undefined && saved.shake === false) saved.motionBlur = "off";
  const s: Settings = { ...DEFAULTS, ...saved, camera: cameraModeOf(saved.camera) };
  for (const key of FEATURES) if (s[key] !== "off") s[key] = "auto";
  for (const key of BOOLEAN_KEYS) if (typeof s[key] !== "boolean") (s as unknown as Record<string, unknown>)[key] = DEFAULTS[key];
  if (s.motionBlur !== "off") s.motionBlur = "auto";
  if (s.toneMapping !== "aces") s.toneMapping = DEFAULTS.toneMapping;
  if (!SCALE_VALUES.includes(s.scale)) s.scale = DEFAULTS.scale;
  if (!FPS_VALUES.includes(s.fps)) s.fps = DEFAULTS.fps;
  if (!WEATHER_VALUES.includes(s.weather)) s.weather = DEFAULTS.weather;
  if (!SEASON_VALUES.includes(s.season)) s.season = DEFAULTS.season;
  if (!Object.hasOwn(RANGES, s.distance)) s.distance = DEFAULTS.distance;
  if (!["low", "medium", "high"].includes(s.vegetation)) s.vegetation = DEFAULTS.vegetation;
  if (!["off", "on", "high"].includes(s.shadows)) s.shadows = DEFAULTS.shadows;
  if (!["manual", "auto"].includes(s.gears)) s.gears = DEFAULTS.gears;
  if (s.headlights !== "auto" && s.headlights !== "on" && s.headlights !== "off") s.headlights = DEFAULTS.headlights;
  if (s.beam !== "low" && s.beam !== "high") s.beam = DEFAULTS.beam;
  if (s.steering !== "buttons" && s.steering !== "tilt") s.steering = DEFAULTS.steering;
  for (const key of ["hour", "fov", "engineVolume", "worldVolume"] as const) {
    if (typeof s[key] !== "number" || !Number.isFinite(s[key])) (s as unknown as Record<string, unknown>)[key] = DEFAULTS[key];
  }
  const aids = typeof s.aids === "object" && s.aids !== null && !Array.isArray(s.aids) ? s.aids : DEFAULTS.aids;
  s.aids = {
    abs: typeof aids.abs === "boolean" ? aids.abs : DEFAULTS.aids.abs,
    tc: typeof aids.tc === "boolean" ? aids.tc : DEFAULTS.aids.tc,
    esc: typeof aids.esc === "boolean" ? aids.esc : DEFAULTS.aids.esc,
  };
  return s;
}

/** The preset these settings match, if any. */
export function presetOf(s: Settings): string | null {
  const hit = PRESETS.find((p) => (Object.keys(p.q) as (keyof Quality)[]).every((k) => p.q[k] === s[k]));
  return hit?.id ?? null;
}

const DENSITY = { low: 0.45, medium: 0.7, high: 1 };

/** What the scene needs from the settings. */
export function graphicsOf(s: Settings): Graphics {
  return {
    scale: s.scale === "auto" ? "auto" : Number(s.scale) / 100,
    adaptiveResolution: s.adaptiveResolution,
    range: { ...RANGES[s.distance], density: DENSITY[s.vegetation] },
    shadows: s.shadows,
    toneMapping: s.toneMapping,
    bloom: s.bloom,
    bloomTier: resolveQuality(s).bloom,
    clouds: s.clouds,
    cloudTier: resolveQuality(s).clouds,
    surfaceDetail: s.surfaceDetail !== "off",
    colorGrade: resolveQuality(s).colorGrade,
    volumetrics: resolveQuality(s).volumetrics,
    planarReflections: resolveQuality(s).planarReflections === "half",
    tier: resolveQuality(s).tier,
    fov: s.fov,
    shake: s.shake,
    motionBlur: s.motionBlur !== "off" && ["high", "ultra"].includes(resolveQuality(s).tier),
  };
}
