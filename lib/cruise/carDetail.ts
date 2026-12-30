import type { Tier } from "./graphicsQuality";

/** What a part of a car is made of, as far as its names and settings can tell. */
export type CarSurface = "paint" | "atlas" | "glass" | "metal" | "rubber" | "brake" | "interior" | "lens" | "plain";

export const GLASS_NAME = /glass|window|windscreen|windshield|lens/i;
export const METAL_NAME = /chrome|(?:^|[_ .-])rim|alloy|aluminium|aluminum|jante/i;
export const PAINT_NAME = /paint|body/i;
const LAMP_NAME = /^(head|tail)(?!rest)|lamp|(?:^|[_ .-])light|^(reverse|reversing|backup)|(?:brake|stop)[_ .-]?light/i;
const BRAKE_NAME = /brake|caliper|(?:^|[_ .-])(disc|rotor)(?![a-z])/i;
const RUBBER_NAME = /tyre|rubber|(?:^|[_ .-])tire/i;
const INTERIOR_NAME = /interior|cabin|cockpit|seat|dashboard|steering_?wheel/i;

export interface SurfaceFacts {
  name: string;
  /** The mesh's name, trusted only for untextured parts. */
  mesh?: string;
  /** The texture, or whether there is one. */
  map?: unknown;
  transparent?: boolean;
  opacity?: number;
}

export const isGlassSurface = (f: SurfaceFacts) => Boolean(f.transparent && (f.opacity ?? 1) < 0.7) || GLASS_NAME.test(f.name);

/**
 * Sorts a material into a surface. A textured one that nothing names is a baked atlas, which
 * covers several substances at once and is left as its author made it.
 */
export function classifySurface(f: SurfaceFacts): CarSurface {
  const named = (re: RegExp) => re.test(f.name) || (!f.map && re.test(f.mesh ?? ""));
  if (LAMP_NAME.test(f.name)) return "lens";
  if (named(BRAKE_NAME)) return "brake";
  if (named(INTERIOR_NAME)) return "interior";
  if (isGlassSurface(f)) return "glass";
  if (named(RUBBER_NAME)) return "rubber";
  if (/paint/i.test(f.name) || (!f.map && PAINT_NAME.test(f.name))) return "paint";
  if (METAL_NAME.test(f.name)) return "metal";
  return f.map ? "atlas" : "plain";
}

export interface CarDetailPreset {
  /** Projected car length (drawn pixels) below which each coarser level takes over. */
  thresholds: readonly number[];
  /** Strength of metallic flakes, rim and disc finish, tyre tread and disc drilling, cabin shading. */
  flakes: number;
  wheels: number;
  tread: number;
  cabin: number;
}

export const CAR_DETAIL: Record<Tier, CarDetailPreset> = {
  low: { thresholds: [150], flakes: 0, wheels: 0, tread: 0, cabin: 0 },
  medium: { thresholds: [220, 75], flakes: 0, wheels: 1, tread: 0, cabin: 1 },
  high: { thresholds: [200, 70], flakes: 1, wheels: 1, tread: 1, cabin: 1 },
  ultra: { thresholds: [160, 55], flakes: 1.35, wheels: 1.25, tread: 1.2, cabin: 1 },
};

export const LOD_HYSTERESIS = 0.15;
export const LOD_FADE_SECONDS = 0.3;

/** How many pixels a length covers at this distance, for a vertical field of view in degrees. */
export function projectedPixels(length: number, distance: number, fovDeg: number, viewportHeight: number): number {
  return (length * viewportHeight) / (2 * Math.max(0.1, distance) * Math.tan((fovDeg * Math.PI) / 360));
}

/** The level to show, holding the current one until the size is clearly past a threshold. */
export function selectLevel(current: number, pixels: number, thresholds: readonly number[]): number {
  let level = Math.min(Math.max(current, 0), thresholds.length);
  while (level < thresholds.length && pixels < thresholds[level] * (1 - LOD_HYSTERESIS)) level++;
  while (level > 0 && pixels > thresholds[level - 1] * (1 + LOD_HYSTERESIS)) level--;
  return level;
}

export interface LodCover {
  level: number;
  from: number;
  /** 0 to 1 through the change from `from` to `level`. */
  t: number;
  /** Share of pixels drawn by small hardware and hidden interior. */
  detail: number;
  /** Share drawn by full geometry; the simplified geometry draws all the others. */
  full: number;
}

export const createCover = (): LodCover => ({ level: 0, from: 0, t: 1, detail: 1, full: 1 });

/** Moves a car's level of detail on; a change under way finishes before the next one starts. */
export function stepCover(c: LodCover, pixels: number, dt: number, thresholds: readonly number[]): LodCover {
  if (c.t >= 1) {
    const next = selectLevel(c.level, pixels, thresholds);
    c.from = c.level;
    if (next !== c.level) {
      c.level = next;
      c.t = 0;
    }
  }
  c.t = Math.min(1, c.t + Math.max(0, dt) / LOD_FADE_SECONDS);
  const far = thresholds.length;
  const detailFrom = c.from === 0 ? 1 : 0;
  const fullFrom = c.from < far ? 1 : 0;
  c.detail = detailFrom + ((c.level === 0 ? 1 : 0) - detailFrom) * c.t;
  c.full = fullFrom + ((c.level < far ? 1 : 0) - fullFrom) * c.t;
  return c;
}
