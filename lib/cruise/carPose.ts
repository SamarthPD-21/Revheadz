/** Where the car stands and how its body and wheels sit at one step. Lengths in m, angles in radians. */
export interface CarPose {
  x: number;
  y: number;
  z: number;
  yaw: number;
  /** The tilt of the ground under the car. */
  tiltP: number;
  tiltR: number;
  /** The body on its springs. */
  roll: number;
  pitch: number;
  heave: number;
  bumpPitch: number;
  bumpRoll: number;
  steer: number;
  /** `turned` is all the rotation so far, never wrapped, so it blends without a jump. */
  wheels: { drop: number; turned: number; compression: number; load: number }[];
}

const TURN = Math.PI * 2;

/** `b` exactly at 1, and exactly `a` at 0 or when the two are the same. */
function mix(a: number, b: number, t: number): number {
  return t === 1 ? b : a + (b - a) * t;
}

/** As `mix`, turning whichever way round is shorter. */
function mixAngle(a: number, b: number, t: number): number {
  if (t === 1) return b;
  const d = b - a;
  return a + (d - TURN * Math.round(d / TURN)) * t;
}

export function createPose(wheels: number): CarPose {
  return {
    x: 0, y: 0, z: 0, yaw: 0, tiltP: 0, tiltR: 0, roll: 0, pitch: 0,
    heave: 0, bumpPitch: 0, bumpRoll: 0, steer: 0,
    wheels: Array.from({ length: wheels }, () => ({ drop: 0, turned: 0, compression: 0, load: 0 })),
  };
}

/** Writes `from` into `out`. Both must have the same number of wheels. */
export function copyPose(out: CarPose, from: CarPose): void {
  out.x = from.x;
  out.y = from.y;
  out.z = from.z;
  out.yaw = from.yaw;
  out.tiltP = from.tiltP;
  out.tiltR = from.tiltR;
  out.roll = from.roll;
  out.pitch = from.pitch;
  out.heave = from.heave;
  out.bumpPitch = from.bumpPitch;
  out.bumpRoll = from.bumpRoll;
  out.steer = from.steer;
  for (let i = 0; i < out.wheels.length; i++) {
    out.wheels[i].drop = from.wheels[i].drop;
    out.wheels[i].turned = from.wheels[i].turned;
    out.wheels[i].compression = from.wheels[i].compression;
    out.wheels[i].load = from.wheels[i].load;
  }
}

/** Writes the pose `alpha` (0 to 1) of the way from `a` to `b` into `out`. All must have the same number of wheels. */
export function blendPose(out: CarPose, a: CarPose, b: CarPose, alpha: number): void {
  out.x = mix(a.x, b.x, alpha);
  out.y = mix(a.y, b.y, alpha);
  out.z = mix(a.z, b.z, alpha);
  out.yaw = mixAngle(a.yaw, b.yaw, alpha);
  out.tiltP = mix(a.tiltP, b.tiltP, alpha);
  out.tiltR = mix(a.tiltR, b.tiltR, alpha);
  out.roll = mix(a.roll, b.roll, alpha);
  out.pitch = mix(a.pitch, b.pitch, alpha);
  out.heave = mix(a.heave, b.heave, alpha);
  out.bumpPitch = mix(a.bumpPitch, b.bumpPitch, alpha);
  out.bumpRoll = mix(a.bumpRoll, b.bumpRoll, alpha);
  out.steer = mix(a.steer, b.steer, alpha);
  for (let i = 0; i < out.wheels.length; i++) {
    out.wheels[i].drop = mix(a.wheels[i].drop, b.wheels[i].drop, alpha);
    out.wheels[i].turned = mix(a.wheels[i].turned, b.wheels[i].turned, alpha);
    out.wheels[i].compression = mix(a.wheels[i].compression, b.wheels[i].compression, alpha);
    out.wheels[i].load = mix(a.wheels[i].load, b.wheels[i].load, alpha);
  }
}
