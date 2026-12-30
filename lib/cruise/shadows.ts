import { Matrix4, Vector3 } from "three";

const basis = new Matrix4();
const inverse = new Matrix4();
const origin = new Vector3();
const up = new Vector3(0, 1, 0);

/** Quantise in the light's plane, so moving the car doesn't move the shadow texel grid. */
export function snapShadowFocus(focus: Vector3, direction: Vector3, span: number, size: number, out: Vector3): Vector3 {
  basis.lookAt(direction, origin, up);
  inverse.copy(basis).transpose();
  out.copy(focus).applyMatrix4(inverse);
  const texel = span / size;
  out.x = Math.round(out.x / texel) * texel;
  out.y = Math.round(out.y / texel) * texel;
  return out.applyMatrix4(basis);
}

export type ShadowLevel = "off" | "on" | "high";

/**
 * The sun's shadow volume for each level. The size never changes while driving, so a texel always
 * covers the same ground and edges don't crawl. `lead` moves the volume ahead of the car, `back` is
 * how far toward the sun casters are picked up, `casterDistance` how far plants cast from.
 */
export const SHADOW_VOLUMES = {
  off: { halfSpan: 48, mapSize: 1024, lead: 0, back: 150, near: 1, far: 300, casterDistance: 40 },
  on: { halfSpan: 48, mapSize: 1024, lead: 14, back: 150, near: 1, far: 300, casterDistance: 40 },
  high: { halfSpan: 56, mapSize: 2048, lead: 18, back: 180, near: 1, far: 360, casterDistance: 55 },
} as const;

/** World size of one shadow-map texel (m). */
export function shadowTexel(level: ShadowLevel): number {
  const v = SHADOW_VOLUMES[level];
  return (v.halfSpan * 2) / v.mapSize;
}

/** Depth bias in the map's own units: a few centimetres plus a share of a texel, whatever the depth range. */
export function shadowBiasForTexel(texel: number, range: number): number {
  return -(0.02 + 0.2 * texel) / range;
}

/** Offset along the normal (m), following the texel size. */
export function shadowNormalBiasForTexel(texel: number): number {
  return Math.max(0.03, texel * 0.48);
}

export interface ShadowFit {
  centerX: number; centerY: number; centerZ: number;
  halfSpan: number;
  near: number; far: number;
  /** Distance from the centre back to the sun light. */
  back: number;
  texel: number;
}

/** Places the fixed-size volume ahead of the car, along the way the camera looks, on the texel grid. */
export class ShadowFitter {
  private readonly ahead = new Vector3();
  private readonly center = new Vector3();
  readonly fit: ShadowFit = { centerX: 0, centerY: 0, centerZ: 0, halfSpan: 48, near: 1, far: 300, back: 150, texel: 96 / 1024 };

  update(focus: Vector3, forwardX: number, forwardZ: number, sunDir: Vector3, level: ShadowLevel): ShadowFit {
    const v = SHADOW_VOLUMES[level];
    const out = this.fit;
    const length = Math.hypot(forwardX, forwardZ);
    const lead = length > 1e-6 ? v.lead / length : 0;
    this.ahead.set(focus.x + forwardX * lead, focus.y, focus.z + forwardZ * lead);
    snapShadowFocus(this.ahead, sunDir, v.halfSpan * 2, v.mapSize, this.center);
    out.centerX = this.center.x;
    out.centerY = this.center.y;
    out.centerZ = this.center.z;
    out.halfSpan = v.halfSpan;
    out.near = v.near;
    out.far = v.far;
    out.back = v.back;
    out.texel = shadowTexel(level);
    return out;
  }
}

/**
 * How firmly the car sits on the road, 0-1, for its contact patch. `load` is the wheels' load shares
 * added up (1 with all of them down), `clearance` how far they hang on average (m).
 */
export function contactGrounding(load: number, clearance: number, airborne: boolean): number {
  if (airborne) return 0;
  const contact = Math.max(0, Math.min(1, 1 - clearance / 0.12));
  return Math.max(0, Math.min(1, load)) * (0.55 + 0.45 * contact);
}

/** Length of a tyre's contact patch (m): the footprint and a short fade ahead of and behind it. */
export const TYRE_PATCH_LENGTH = 0.66;
/** How much wider than the tyre the patch is drawn (m), shared by its two sides. All of it is fade. */
export const TYRE_PATCH_MARGIN = 0.08;
/** Darkness at the middle of a loaded tyre's patch: the car's soft patch adds to it underneath. */
export const TYRE_PATCH_OPACITY = 0.55;

/**
 * Darkness, 0-1, of a tyre's contact patch. `x` and `y` run -1 to 1 along and across the patch:
 * solid under the middle of the footprint, then feathering smoothly to nothing at the rim.
 */
export function tyrePatchAlpha(x: number, y: number): number {
  const d = Math.min(1, Math.hypot(Math.max(0, Math.abs(x) - 0.2) / 0.8, Math.max(0, Math.abs(y) - 0.45) / 0.55));
  return 1 - d * d * (3 - 2 * d);
}
