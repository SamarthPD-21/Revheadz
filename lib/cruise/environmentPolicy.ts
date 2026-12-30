import type { CloudQuality } from "./graphicsQuality";

export const capturePolicy = {
  dome: { size: 64, interval: 8000, id: 1 },
  layered: { size: 64, interval: 5000, id: 2 },
  quarter: { size: 128, interval: 3000, id: 3 },
  half: { size: 128, interval: 2000, id: 4 },
} as const satisfies Record<CloudQuality, object>;

const ramp = (x: number, from: number, to: number) => {
  const t = Math.min(1, Math.max(0, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/** Extra share of the captured sky the world takes under a dark daytime cloud deck. */
export const OVERCAST_FILL = 0.8;

/**
 * How strongly the captured sky lights the world. A dark cloud deck captures far dimmer than the
 * clear dome behind it, so daytime overcast gets more of it to keep its soft fill.
 */
export function skyLevel(elevation: number, darkness = 0): number {
  const day = ramp(elevation, -4, 8);
  return (0.15 + 0.3 * day) * (1 + OVERCAST_FILL * ramp(darkness, 0.2, 0.65) * day);
}

/** Clear coat reflectance head-on: stronger only while a low sun colours the sky. */
export const COAT_F0 = { plain: 0.04, lowSun: 0.05 };

/** Share of the captured sky a car's lacquer mirrors once the sun is well up. */
export const HIGH_SUN_SHARE = 0.6;

/**
 * How a car's lacquer and glass mirror the sky. The world takes only a share of the capture, which
 * leaves clouds too faint to see in paint, so these surfaces take more: all of it around sunrise and
 * sunset, less under a high sun so the paint keeps its colour. Night keeps the ordinary level.
 */
export function carSkyMirror(elevation: number, darkness = 0, out = { gain: 1, f0: COAT_F0.plain }): { gain: number; f0: number } {
  const sky = ramp(elevation, -8, -2);
  const high = ramp(elevation, 6, 20);
  const share = 1 - (1 - HIGH_SUN_SHARE) * high;
  const gain = Math.max(1, share / skyLevel(elevation, darkness));
  out.gain = 1 + (gain - 1) * sky;
  out.f0 = COAT_F0.plain + (COAT_F0.lowSun - COAT_F0.plain) * sky * (1 - high);
  return out;
}

export class RefreshGate {
  private candidate = NaN;
  private since = 0;
  last = -Infinity;

  due(key: number, now: number, interval: number): boolean {
    if (key !== this.candidate) {
      this.candidate = key;
      this.since = now;
    }
    return now - this.since >= 150 && now - this.last >= interval;
  }
}
