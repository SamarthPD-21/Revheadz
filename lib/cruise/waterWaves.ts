import type { Tier } from "./graphicsQuality";
import { clamp, smoothstep } from "./noise";

function wave(length: number, heading: number, amplitude: number, phase: number, reach: number) {
  const k = 2 * Math.PI / length;
  return { x: k * Math.cos(heading), z: k * Math.sin(heading), rate: Math.sqrt(9.81 * k), amplitude, phase, reach };
}

// Deep-water dispersion. Retire the shortest waves first as the grid opens out.
export const WAVES = [
  wave(13.4, 0.53, 0.058, 0, 150),
  wave(8.2, -0.81, 0.032, 1.9, 92),
  wave(5.8, 1.26, 0.016, 4.3, 60),
  wave(4.2, -0.24, 0.009, 2.4, 40),
];

const full = { spacing: 0.5, waves: 4, ripples: 4, shore: true, planar: true };
export const WATER_QUALITY = {
  low: { spacing: 2, waves: 2, ripples: 3, shore: false, planar: false },
  medium: { spacing: 1, waves: 3, ripples: 3, shore: true, planar: false },
  high: full,
  ultra: full,
} satisfies Record<Tier, typeof full>;

// Shared with the fragment shader. Measure elevation against the mean plane
// so a passing crest cannot switch its own filtering on and off.
export const SLOPE_FILTER = {
  elevation: [0.015, 0.28],
  distance: [20, 220],
  footprint: [0.06, 1.5],
} as const;

export function waterSlopeWeight(elevation: number, distance: number, footprint: number) {
  return (0.035 + 0.965 * smoothstep(...SLOPE_FILTER.elevation, elevation))
    * (1 - smoothstep(...SLOPE_FILTER.distance, distance))
    * (1 - smoothstep(...SLOPE_FILTER.footprint, footprint));
}

export const STILL_DEPTH = 0.35;
export const FULL_DEPTH = 2.2;

export function waterStrength(wind: number, frozen: boolean): number {
  return frozen ? 0 : 1.15 + 0.5 * clamp(wind, 0, 1);
}

/** Reference surface at a given depth, before the camera's distance fade. */
export function waterSample(x: number, z: number, time: number, depth: number, wind: number, frozen: boolean, tier: Tier) {
  const strength = waterStrength(wind, frozen) * smoothstep(STILL_DEPTH, FULL_DEPTH, depth);
  let height = 0, dx = 0, dz = 0;
  for (let i = 0; i < WATER_QUALITY[tier].waves; i++) {
    const w = WAVES[i];
    const angle = w.x * x + w.z * z + w.phase - time * w.rate;
    height += w.amplitude * Math.sin(angle);
    const slope = w.amplitude * Math.cos(angle);
    dx += w.x * slope;
    dz += w.z * slope;
  }
  const length = Math.hypot(strength * dx, 1, strength * dz);
  return { height: strength * height, nx: -dx * strength / length, ny: 1 / length, nz: -dz * strength / length };
}

/** All grid levels, including the ground lattice, divide this translation. */
export function waterOrigin(metres: number): number {
  return Math.round(metres / 4) * 4;
}
