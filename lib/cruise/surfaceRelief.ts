/** Close-range parallax relief: where it applies, how far it reaches and how it marches. */
import { clamp, hash2, smoothstep } from "./noise";
import { highwayAt } from "./road";
import { SURFACE_SEED, type SurfaceTier } from "./surfaceNoise";

/** Parallax steps (fewest head on, most at a glance) and reach (m) by graphics tier. */
export const RELIEF_TIERS: Record<SurfaceTier, { min: number; max: number; reach: number }> = {
  low: { min: 0, max: 0, reach: 0 },
  medium: { min: 0, max: 0, reach: 0 },
  high: { min: 4, max: 6, reach: 12 },
  ultra: { min: 6, max: 10, reach: 20 },
};
export const MAX_RELIEF_STEPS = 10;
/** Share of the reach drawn at full depth. */
export const RELIEF_FADE_FROM = 0.5;
/** Cosine of the view angle below which the relief is flat, and above which it is whole. */
export const RELIEF_GRAZE = [0.1, 0.35] as const;
/** Depth between the top and bottom of each height map as marched, m. */
export const RELIEF_DEPTH = { gravel: 0.03, kerb: 0.025, cobble: 0.035, rock: 0.16 } as const;
/** Metres covered by one cobble tile. */
export const COBBLE_TILE_M = 1.2;

export function reliefSteps(tier: SurfaceTier, facing: number): number {
  const { min, max } = RELIEF_TIERS[tier];
  return Math.floor(max + (min - max) * clamp(facing, 0, 1) + 0.5);
}

/** How much of the depth is left at this distance, view angle, snow, wetness and paint cover. */
export function reliefWeight(dist: number, reach: number, facing: number, snow = 0, wet = 0, paint = 0): number {
  if (reach <= 0) return 0;
  return (1 - smoothstep(reach * RELIEF_FADE_FROM, reach, dist))
    * smoothstep(RELIEF_GRAZE[0], RELIEF_GRAZE[1], facing)
    * (1 - 0.85 * snow)
    * (1 - 0.85 * smoothstep(0.35, 1, wet))
    * (1 - clamp(paint, 0, 1));
}

/**
 * The share of the full shift at which the view ray meets the height field (`height(t)` in 0..1,
 * 1 on top), stepping down and then refining once between the last two steps.
 */
export function reliefMarch(height: (t: number) => number, steps: number): number {
  const count = Math.min(MAX_RELIEF_STEPS, steps);
  if (count <= 0) return 0;
  let depth = 0, previous = 0, surface = 1 - height(0), before = surface;
  for (let i = 0; i < count && depth < surface; i++) {
    previous = depth;
    before = surface - depth;
    depth += 1 / count;
    surface = 1 - height(depth);
  }
  const after = surface - depth;
  const t = before - after > 1e-5 ? clamp(before / (before - after), 0, 1) : 0;
  return previous + (depth - previous) * t;
}

/** Stretches of cobbled drainage strip: a fixed share of 160 m blocks, eased in and out. */
export const COBBLE_BLOCK = 160;
export function cobbleAt(s: number): number {
  const block = Math.floor(s / COBBLE_BLOCK);
  if (hash2(block, 0, SURFACE_SEED + 20) / 4294967296 >= 0.3) return 0;
  const along = s - block * COBBLE_BLOCK;
  return smoothstep(0, 6, along) * (1 - smoothstep(COBBLE_BLOCK - 6, COBBLE_BLOCK, along)) * (1 - highwayAt(s));
}
