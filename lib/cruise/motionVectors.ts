/**
 * The sums behind velocity motion blur. Velocities are in pixels of the drawing buffer and cover
 * the time the shutter is open, so a streak has the same length whatever the frame rate.
 */
export interface MotionProfile {
  /** Velocity buffer size as a share of the frame. */
  scale: number;
  /** Side of one tile, in frame pixels. */
  tile: number;
  samples: number;
  /** Longest streak, pixels. */
  cap: number;
}

export const MOTION_PROFILES = {
  high: { scale: 0.5, tile: 16, samples: 5, cap: 10 },
  ultra: { scale: 1, tile: 16, samples: 9, cap: 18 },
} as const satisfies Record<string, MotionProfile>;

/** How long the shutter stays open, s. */
export const SHUTTER = 1 / 120;
/** Movement shorter than this is left sharp, pixels. */
export const MIN_MOTION = 0.5;
/** A frame longer than this has no usable history, s. */
export const LONG_FRAME = 0.1;
/** A camera that moved or turned further than this in one frame was cut, not flown (m, rad). */
export const CUT_DISTANCE = 12;
export const CUT_ANGLE = 0.35;
/** Depth difference over which one sample goes from level with another to behind it, as a share of the distance. */
export const DEPTH_SOFTNESS = 0.05;

/** What turns one frame's displacement into the shutter's. */
export function shutterScale(dt: number): number {
  return dt > 0 ? SHUTTER / dt : 0;
}

export function historyUsable(dt: number, moved: number, turned: number): boolean {
  return dt > 0 && dt <= LONG_FRAME && moved <= CUT_DISTANCE && turned <= CUT_ANGLE;
}

/** The velocity buffer and tile grid for a frame of `width` x `height` pixels. */
export function motionSizes(width: number, height: number, { scale, tile }: MotionProfile) {
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const texels = Math.max(1, Math.round(tile * scale));
  return { width: w, height: h, texels, columns: Math.ceil(w / texels), rows: Math.ceil(h / texels) };
}

/** The most a wheel is allowed to smear, and the most it is turned back to work that out, rad. */
export const WHEEL_SMEAR = 0.6;
const WHEEL_BACK = 2.5;

/**
 * How far to turn a wheel back to find where it was, from the angle it really turned (never
 * wrapped, so a fast wheel cannot seem to run backwards). Limited so the shutter's share of the
 * turn stays small.
 */
export function wheelSweep(turned: number, shutter: number): number {
  if (!Number.isFinite(turned) || !(shutter > 0)) return 0;
  const most = Math.min(WHEEL_BACK, WHEEL_SMEAR / shutter);
  return Math.max(-most, Math.min(most, turned));
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/**
 * How much one sample counts towards a pixel, `distance` pixels away along the streak. A nearer
 * sample counts only if its own movement reaches the pixel; a farther one only if the pixel is
 * moving far enough to uncover it. A still car therefore stays sharp over a moving road.
 * Mirrored by `WEIGHT_GLSL`.
 */
export function sampleWeight(distance: number, ownSpeed: number, ownDepth: number, speed: number, depth: number): number {
  const soft = Math.max(0.01, Math.min(ownDepth, depth) * DEPTH_SOFTNESS);
  const front = clamp01(1 - (depth - ownDepth) / soft);
  const behind = clamp01(1 - (ownDepth - depth) / soft);
  const reach = (length: number) => clamp01(length * 0.5 - distance + 1) * clamp01(length - MIN_MOTION);
  return front * reach(speed) + behind * reach(ownSpeed);
}

export const WEIGHT_GLSL = `
      float motionReach(float len, float dist) {
        return clamp(len * 0.5 - dist + 1.0, 0.0, 1.0) * clamp(len - ${MIN_MOTION}, 0.0, 1.0);
      }
      float motionWeight(float dist, float ownSpeed, float ownDepth, float speed, float depth) {
        float soft = max(0.01, min(ownDepth, depth) * ${DEPTH_SOFTNESS});
        float front = clamp(1.0 - (depth - ownDepth) / soft, 0.0, 1.0);
        float behind = clamp(1.0 - (ownDepth - depth) / soft, 0.0, 1.0);
        return front * motionReach(speed, dist) + behind * motionReach(ownSpeed, dist);
      }`;
