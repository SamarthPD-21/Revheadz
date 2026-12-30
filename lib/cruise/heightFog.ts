import type { Forecast } from "./forecast";
import type { QualityFeatures } from "./graphicsQuality";
import { smoothstep } from "./noise";
import { WATER_Y } from "./road";

/**
 * Mist that lies on the land: thickest in hollows and over water, thinning with height above the
 * ground. The scattering shader carries the same density and integration steps.
 */
export const HEIGHT_FOG = {
  /** Extinction per metre where the mist is thickest. */
  peak: 0.0055,
  /** Height over which it thins to 1/e, m. */
  scale: 14,
  /** Share on open ground, and what a hollow or nearby water adds to it. */
  base: 0.08,
  valley: 0.7,
  water: 0.75,
  /** The march starts past the car and stops where the distance haze takes over, m. */
  start: 9,
  max: 900,
} as const;

/** Raymarch steps per texel. */
export const FOG_SAMPLES: Record<QualityFeatures["volumetrics"], number> = { off: 0, quarter: 6, "quarter-enhanced": 10 };

/** Below this much mist nothing is marched. */
export const NEGLIGIBLE_MIST = 0.02;

/** The mist is raymarched only where the scene's depth can be had; everywhere else the fog stays analytic. */
export function fogMode(quality: QualityFeatures["volumetrics"], depthResolves: boolean): "march" | "analytic" {
  return quality !== "off" && depthResolves ? "march" : "analytic";
}

/**
 * Share of light left by the mist on a straight ray to a point at height `targetY`, `dist` m off:
 * density falls with height over a flat floor, averaged exactly between the ray's two ends. The
 * materials' fog chunk does the same. `density` is the extinction on the floor.
 */
export function analyticTransmittance(cameraY: number, floorY: number, targetY: number, dist: number, density: number): number {
  const length = Math.max(HEIGHT_FOG.start, Math.min(dist, HEIGHT_FOG.max)) - HEIGHT_FOG.start;
  const eye = Math.max(cameraY - floorY, 0) / HEIGHT_FOG.scale;
  const end = Math.max(targetY - floorY, 0) / HEIGHT_FOG.scale;
  const rise = end - eye;
  const mean = Math.abs(rise) < 0.01 ? Math.exp(-0.5 * (eye + end)) : (Math.exp(-eye) - Math.exp(-end)) / rise;
  return Math.exp(-density * mean * length);
}

/** How much mist the air holds, 0..1: dawn above all, then rain and haze; none on a clear day. */
export function fogMist({ haze, rain, snow = 0 }: Pick<Forecast, "haze" | "rain" | "snow">, elevation: number, hour: number): number {
  const low = smoothstep(-8, -1, elevation) * (1 - smoothstep(6, 18, elevation));
  const twilight = low * (hour < 12 ? 0.95 : 0.3);
  const mist = twilight + 0.8 * smoothstep(0.1, 1, haze) + 0.55 * rain + 0.25 * snow;
  return Math.min(1, mist);
}

/** Share of the peak density at a place, from how much of a hollow it is and how near water (each 0..1). */
export function fogConcentration(valley: number, water: number): number {
  return Math.min(1, HEIGHT_FOG.base + HEIGHT_FOG.valley * valley + HEIGHT_FOG.water * water);
}

/** Extinction per metre `above` metres over the ground (or the water). */
export function fogDensity(above: number, concentration: number, mist: number): number {
  return HEIGHT_FOG.peak * mist * concentration * Math.exp(-Math.max(0, above) / HEIGHT_FOG.scale);
}

/** Where in each step the density is read: the same for every ray, so neighbouring rays agree. */
export const MARCH_STEP_AT = 0.5;

/** Where step `k` of `n` begins along a march of `length` m: shorter steps close by. */
export function marchEdge(k: number, n: number, length: number): number {
  const s = k / n;
  return length * s * (0.35 + 0.65 * s);
}

/**
 * Optical depth from the march's start to `end` m along a ray, front to back with `samples` steps.
 * `density` is read at a distance from the eye.
 */
export function opticalDepth(density: (t: number) => number, end: number, samples: number, at = MARCH_STEP_AT): number {
  const length = Math.min(end, HEIGHT_FOG.max) - HEIGHT_FOG.start;
  if (!(length > 0) || samples <= 0) return 0;
  let depth = 0;
  for (let k = 0; k < samples; k++) {
    const from = marchEdge(k, samples, length);
    const step = marchEdge(k + 1, samples, length) - from;
    depth += density(HEIGHT_FOG.start + from + step * at) * step;
  }
  return depth;
}

/** Distance over which the distance fog and the mist are compared, m. */
const SHARED_M = 250;
/** The distance fog always keeps at least this share of its density, so far haze stays. */
const KEPT = 0.7;

/** The optical depth the mist lays over the near distance, on ordinary ground. */
export function overlapDepth(mist: number): number {
  return mist < NEGLIGIBLE_MIST ? 0 : fogDensity(HEIGHT_FOG.scale * 0.2, 0.3, mist) * (SHARED_M - HEIGHT_FOG.start);
}

/** The exponential-squared fog's density once the mist has taken over `overlap` of its optical depth. */
export function reducedFogDensity(density: number, overlap: number): number {
  if (!(overlap > 0)) return density;
  const d = density * SHARED_M;
  return Math.sqrt(Math.max(d * d - overlap, KEPT * KEPT * d * d)) / SHARED_M;
}

/** Texels each way, and metres each, of the coarse ground under the mist. */
export const FOG_GRID = 128;
export const FOG_CELL = 50;
/** Heights are stored in a byte: metres of the lowest value, and the span of all 256. */
export const FOG_HEIGHT_MIN = -32;
export const FOG_HEIGHT_SPAN = 510;

const WIDE = 6;
const NEAR = 3;

/**
 * The pooled ground under the mist, one RGBA byte texel per 50 m: height, how far it lies below
 * its surroundings, and how much water is near. Filled from the far ground's lattice.
 */
export class FogTerrain {
  readonly data = new Uint8Array(FOG_GRID * FOG_GRID * 4);
  /** Lattice index of the first texel. */
  gx0 = 0;
  gz0 = 0;
  private readonly height = new Float32Array(FOG_GRID * FOG_GRID);
  private readonly heightSum = new Float64Array((FOG_GRID + 1) ** 2);
  private readonly waterSum = new Float64Array((FOG_GRID + 1) ** 2);

  /** `heights` is a size×size lattice (rows of x) starting at lattice point gx, gz. */
  load(heights: ArrayLike<number>, size: number, gx: number, gz: number): void {
    const n = FOG_GRID, w = n + 1;
    const offset = (size - n) >> 1;
    this.gx0 = gx + offset;
    this.gz0 = gz + offset;
    const { height, heightSum, waterSum, data } = this;
    for (let j = 0; j < n; j++) {
      const z = Math.max(0, Math.min(size - 1, j + offset));
      for (let i = 0; i < n; i++) {
        const x = Math.max(0, Math.min(size - 1, i + offset));
        const ground = heights[z * size + x];
        const k = j * n + i;
        height[k] = Math.max(ground, WATER_Y);
        const at = (j + 1) * w + i + 1;
        heightSum[at] = height[k] + heightSum[at - 1] + heightSum[at - w] - heightSum[at - w - 1];
        waterSum[at] = (ground < WATER_Y ? 1 : 0) + waterSum[at - 1] + waterSum[at - w] - waterSum[at - w - 1];
      }
    }
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        const low = this.mean(heightSum, i, j, WIDE) - height[k];
        data[k * 4] = Math.round(Math.max(0, Math.min(1, (height[k] - FOG_HEIGHT_MIN) / FOG_HEIGHT_SPAN)) * 255);
        data[k * 4 + 1] = Math.round(smoothstep(-3, 18, low) * 255);
        data[k * 4 + 2] = Math.round(Math.min(1, 2 * this.mean(waterSum, i, j, NEAR)) * 255);
        data[k * 4 + 3] = 255;
      }
    }
  }

  private mean(sum: Float64Array, i: number, j: number, r: number): number {
    const w = FOG_GRID + 1;
    const x0 = Math.max(0, i - r), x1 = Math.min(FOG_GRID, i + r + 1);
    const z0 = Math.max(0, j - r), z1 = Math.min(FOG_GRID, j + r + 1);
    return (sum[z1 * w + x1] - sum[z1 * w + x0] - sum[z0 * w + x1] + sum[z0 * w + x0]) / ((x1 - x0) * (z1 - z0));
  }

  /** One channel, 0..1, between the four texels from byte `k`. */
  private blend(k: number, fx: number, fz: number): number {
    const d = this.data, row = FOG_GRID * 4;
    const near = d[k] + (d[k + 4] - d[k]) * fx;
    const far = d[k + row] + (d[k + row + 4] - d[k + row]) * fx;
    return (near + (far - near) * fz) / 255;
  }

  /** Reused result for `sample()`. */
  private readonly sampled = { groundY: 0, concentration: 0 };

  /** Samples the pooled ground at a world x,z, blended between texels so it never steps. */
  sample(x: number, z: number): { groundY: number; concentration: number } {
    const u = Math.max(0, Math.min(FOG_GRID - 1, x / FOG_CELL - this.gx0));
    const v = Math.max(0, Math.min(FOG_GRID - 1, z / FOG_CELL - this.gz0));
    const i = Math.min(FOG_GRID - 2, Math.floor(u));
    const j = Math.min(FOG_GRID - 2, Math.floor(v));
    const k = (j * FOG_GRID + i) * 4;
    const fx = u - i, fz = v - j;
    const out = this.sampled;
    out.groundY = this.blend(k, fx, fz) * FOG_HEIGHT_SPAN + FOG_HEIGHT_MIN;
    out.concentration = fogConcentration(this.blend(k + 1, fx, fz), this.blend(k + 2, fx, fz));
    return out;
  }
}
