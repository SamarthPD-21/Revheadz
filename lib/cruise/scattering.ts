import type { Forecast } from "./forecast";
import type { QualityFeatures } from "./graphicsQuality";
import { BEAM_ANGLE, BEAM_PROFILES, type Beam } from "./headlights";
import { smoothstep } from "./noise";

export type ScatterQuality = QualityFeatures["volumetrics"];

export const SCATTER_SAMPLES: Record<ScatterQuality, { sun: number; cone: number }> = {
  off: { sun: 0, cone: 0 },
  quarter: { sun: 6, cone: 4 },
  "quarter-enhanced": { sun: 10, cone: 6 },
};

/** Distance in front of the camera, m, of a stored perspective depth (0 at the near plane). */
export function linearDepth(depth: number, near: number, far: number): number {
  return (near * far) / (far - depth * (far - near));
}

/** The wedge of air a beam lights, in the lamp's frame: inside a round cone and between two slopes. */
export interface BeamBounds {
  slope: number;
  top: number;
  bottom: number;
  reach: number;
}

/** Heights (per metre ahead) past which the beam profiles give no light. */
const BEAM_TOP = { low: 0.016, high: 0.21 } as const;
const BEAM_BOTTOM = -0.3;
/** The air right against the lamp is left out. */
const LAMP_CLEARANCE = 0.3;

export function beamBounds(beam: Beam): BeamBounds {
  const { spread, reach } = BEAM_PROFILES[beam];
  const slope = Math.min(Math.tan(BEAM_ANGLE), Math.hypot(spread, BEAM_BOTTOM));
  return { slope, top: BEAM_TOP[beam], bottom: BEAM_BOTTOM, reach };
}

const span = [0, 0];

/** Keeps the part of the span where c0 + c1·t <= 0. */
function clip(c0: number, c1: number): void {
  if (c1 > 1e-9) span[1] = Math.min(span[1], -c0 / c1);
  else if (c1 < -1e-9) span[0] = Math.max(span[0], -c0 / c1);
  else if (c0 > 0) span[1] = -1;
}

/**
 * The part of a ray inside the lit wedge, in the lamp's frame (x right, y up, z ahead), no farther
 * than `maxT`. Writes [from, to] into `out`. The scattering shader carries the same steps.
 */
export function coneSegment(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  { slope, top, bottom, reach }: BeamBounds,
  maxT: number,
  out: number[],
): boolean {
  span[0] = 0;
  span[1] = maxT;
  clip(LAMP_CLEARANCE - oz, -dz);
  clip(oz - reach, dz);
  clip(oy - top * oz, dy - top * dz);
  clip(bottom * oz - oy, bottom * dz - dy);
  const k = slope * slope;
  const a = dx * dx + dy * dy - k * dz * dz;
  const b = ox * dx + oy * dy - k * oz * dz;
  const c = ox * ox + oy * oy - k * oz * oz;
  if (Math.abs(a) < 1e-9) clip(c, 2 * b);
  else {
    const disc = b * b - a * c;
    if (disc > 0) {
      const root = Math.sqrt(disc);
      if (a > 0) {
        span[0] = Math.max(span[0], (-b - root) / a);
        span[1] = Math.min(span[1], (-b + root) / a);
      } else {
        // inside is outside the two crossings; clipping away the backward cone leaves one side
        const first = (-b + root) / a;
        const second = (-b - root) / a;
        if (Math.min(span[1], first) > span[0]) span[1] = Math.min(span[1], first);
        else span[0] = Math.max(span[0], second);
      }
    } else if (a > 0) span[1] = -1;
  }
  out[0] = span[0];
  out[1] = span[1];
  return span[1] > span[0];
}

/** The share of light left after `distance` m of the scene's exponential-squared fog. */
export function transmittance(distance: number, density: number): number {
  const d = distance * density;
  return Math.exp(-d * d);
}

/** How much of a headlight beam the air shows, 0..1: nothing without fog, rain or snow. */
export function airScatter({ haze, rain, snow = 0 }: Pick<Forecast, "haze" | "rain" | "snow">): number {
  return Math.max(smoothstep(0.15, 0.8, haze), 0.6 * rain, 0.7 * snow);
}

/** `flare` is how strongly the lens flare already lights the sun, 0..1. */
export function sunShaftStrength(elevation: number, cloud: number, flare: number): number {
  const low = smoothstep(0, 3, elevation) * (1 - smoothstep(14, 30, elevation));
  return 0.28 * low * (1 - smoothstep(0.2, 0.75, cloud)) * (1 - 0.35 * flare);
}

/** `forward` is the sun's direction along the view; u, v are where it falls on screen (0..1). */
export function sunScreenFade(forward: number, u: number, v: number): number {
  const outside = Math.max(0, -u, u - 1, -v, v - 1);
  return smoothstep(0.05, 0.35, forward) * (1 - smoothstep(0, 0.3, outside));
}

/**
 * Where a quarter-size texel reads the scene's depth, in frame pixels from its centre along each
 * axis. Four by four reaches every pixel under the texel, so nothing thin is stepped over.
 */
export const SCATTER_FOOTPRINT = [-1.5, -0.5, 0.5, 1.5] as const;

/** How much deeper than the pixel a texel may lie, as a share of its distance, before it loses weight and then all of it. */
export const DEPTH_TOLERANCE = { full: 0.05, none: 0.5 } as const;

/**
 * The share of a quarter-size texel's light a pixel may take, both distances in metres. Light
 * gathered well behind the pixel has to go unused, or it would shine through whatever is in front.
 */
export function depthAccept(pixelZ: number, texelZ: number): number {
  return 1 - smoothstep(DEPTH_TOLERANCE.full, DEPTH_TOLERANCE.none, texelZ / pixelZ - 1);
}

/** How far past the screen's edge, in clip units, the sun's flare takes to fade away. */
const FLARE_MARGIN = 0.35;

/** The flare's brightness for a sun at clip coordinates x, y. */
export function flareFade(x: number, y: number): number {
  return 1 - smoothstep(0, FLARE_MARGIN, Math.max(Math.abs(x), Math.abs(y)) - 1);
}
