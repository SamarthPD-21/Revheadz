import type { Forecast } from "./forecast";
import { smoothstep } from "./noise";

export type Headlights = "auto" | "on" | "off";
export type Beam = "low" | "high";

export const BEAM_ANGLE = 0.66;
export const BEAM_PENUMBRA = 0.2;
export const BEAM_DECAY = 0.25;
export const BEAM_PROFILES = {
  low: { reach: 82, intensity: 380, core: 0.19, spread: 0.49 },
  high: { reach: 156, intensity: 610, core: 0.27, spread: 0.62 },
} as const;

export const REFLECTOR_RANGE = {
  low: { fade: 64, reach: 138 },
  high: { fade: 115, reach: 200 },
} as const;

export function moonlightAmbient(phase: number, night: number, cloud: number): number {
  const illuminated = 0.5 + 0.5 * Math.cos(phase);
  return (0.015 + 0.13 * illuminated) * night * (1 - cloud * 0.8);
}

/** Beam projection in tangent space, with positive right pointing toward the kerb. */
export function beamTransmission(beam: Beam, right: number, up: number): number {
  const { core, spread } = BEAM_PROFILES[beam];
  const sides = 1 - smoothstep(core, spread, Math.abs(right));
  const hotspot = smoothstep(-0.115, -0.03, up) ** 2;
  const foreground = 0.065 * smoothstep(-0.29, -0.09, up);
  const near = 0.22 * smoothstep(-0.3, -0.11, up) * (1 - smoothstep(-0.075, -0.03, up));
  const lower = Math.max(foreground + (1 - foreground) * hotspot, near);
  if (beam === "high") {
    const upper = (1 - smoothstep(0.035, 0.21, up)) * smoothstep(-0.04, 0.01, up);
    return sides * (lower * (1 - smoothstep(-0.017, 0.015, up)) + 0.23 * upper);
  }
  const step = 0.011 * smoothstep(0.015, 0.13, right);
  const cutoff = 1 - smoothstep(-0.019 + step, 0.005 + step, up);
  return sides * lower * cutoff;
}

export function headlightsOn(mode: Headlights, elevation: number, weather: Forecast, ignition: boolean): boolean {
  return ignition && mode !== "off" && (mode === "on" || elevation <= 3 || weather.rain > 0.02 || (weather.snow ?? 0) > 0.02 || weather.haze >= 0.5);
}

export function toggleHeadlights(mode: Headlights, elevation: number, weather: Forecast): Headlights {
  return headlightsOn(mode, elevation, weather, true) ? "off" : "on";
}

export function moonPhase(seed: number): number {
  let n = (seed ^ 0x5bd1e995) >>> 0;
  n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296 * Math.PI * 2;
}

/** Eyes close down quickly under a lamp and open slowly after it: no flicker between poles. */
export function adaptGlare(current: number, target: number, dt: number): number {
  const rate = target > current ? 2.5 : 0.45;
  return current + (target - current) * (1 - Math.exp(-rate * Math.max(0, dt)));
}
