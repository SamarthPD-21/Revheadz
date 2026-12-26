import type { QualityFeatures } from "./graphicsQuality";

/**
 * Glow comes only from surfaces that mark themselves as sources, in the scene target's alpha:
 * 1 is an ordinary surface, and anything below it is 1 minus how strongly the fragment glows.
 */
export const BLOOM_THRESHOLD = 1;
export const BLOOM_KNEE = 0.4;
/** The brightest a source counts for, so the sun's disc cannot flood the frame. */
export const BLOOM_CAP = 8;
/** Weights under this are blending round-off. */
export const BLOOM_FLOOR = 0.004;
export const BLOOM_LEVELS_MAX = 5;
/** Retroreflectors glow a little, in a tight halo. */
export const REFLECTOR_WEIGHT = 0.35;
/** The reflector gain at which a reflector has its whole weight (the shader's own cap). */
export const REFLECTOR_FULL_GAIN = 1.6;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

export function encodeAlpha(weight: number): number {
  return 1 - clamp01(weight);
}

/** How much of a source of this peak brightness blooms: a soft knee below the threshold, linear above. */
export function brightPart(peak: number): number {
  const soft = Math.min(2 * BLOOM_KNEE, Math.max(0, peak - BLOOM_THRESHOLD + BLOOM_KNEE));
  return Math.max((soft * soft) / (4 * BLOOM_KNEE), peak - BLOOM_THRESHOLD);
}

/** What the extraction shader takes from one texel of the scene (kept in step with it). */
export function extracted([r, g, b]: [number, number, number], alpha: number): [number, number, number] {
  if (![r, g, b, alpha].every(Number.isFinite)) return [0, 0, 0];
  const weight = clamp01(1 - alpha);
  const peak = Math.max(r, g, b);
  if (weight < BLOOM_FLOOR || peak <= 0) return [0, 0, 0];
  const gain = (weight * brightPart(Math.min(peak, BLOOM_CAP))) / peak;
  return [r * gain, g * gain, b * gain];
}

export function reflectorWeight(retroGain: number): number {
  return REFLECTOR_WEIGHT * clamp01(retroGain / REFLECTOR_FULL_GAIN);
}

/** The sun's disc glows while it is low; cloud takes it away. Elevation in degrees, cloud 0..1. */
export function sunBloomWeight(elevation: number, cloud: number): number {
  return 0.5 * smoothstep(0, 2, elevation) * (1 - smoothstep(8, 20, elevation)) * (1 - smoothstep(0.2, 0.5, cloud));
}

/** The size of pyramid level `level` (0 is half resolution) for a buffer `size` pixels long. */
export function bloomSize(size: number, level: number): number {
  return Math.max(1, Math.ceil(size / 2 ** (level + 1)));
}

export function bloomLevels(tier: QualityFeatures["bloom"] | undefined): number {
  return tier === "enhanced" ? 5 : tier === "standard" ? 4 : 3;
}
