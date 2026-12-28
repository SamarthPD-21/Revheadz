import { contact, type Contact } from "./surfaceContact";
import type { Footing } from "./ground";
import type { Chassis } from "./handling";
import { WATER_Y } from "./road";
import {
  createSuspension, resetSuspension, roughHeight, stepSpring, stepSuspension,
  type Spring, type SuspensionState, type SuspensionStep, type WheelSamples,
} from "./suspension";

const G = 9.81;

/** Where a tyre stands, from the middle of the car: x ahead, z to the right, m. */
export interface WheelSpot {
  x: number;
  z: number;
  front: boolean;
  /** Radius of the tyre, m. */
  r: number;
}

/** The ground under each wheel and what its suspension is doing, in the wheels' own order. Reused each step. */
export interface WheelContacts extends WheelSamples {
  surfaces: Contact[];
  /** m. */
  height: Float64Array;
  /** The small bumps on top of that, m; 0 on the road. */
  rough: Float64Array;
}

/** How the car stands, and what it remembers from one step to the next. Angles in radians. */
export interface Stance {
  /** Height of the car's origin, m, and how fast it's rising, m/s. */
  y: number;
  vy: number;
  /** The wheels have left the ground. */
  airborne: boolean;
  /** The whole car's tilt, following the ground: nose up, and left side up. */
  tiltP: number;
  tiltR: number;
  /** The body on its springs: squat and dive, and roll (on a bike, its lean). */
  pitch: number;
  pitchVel: number;
  roll: number;
  /** The body over its suspension. */
  readonly heave: Spring;
  readonly bumpPitch: Spring;
  readonly bumpRoll: Spring;
  /** Per-wheel suspension state; made on first use when a caller keeps its own Stance. */
  suspension?: SuspensionState;
}

/** The car as it's stood on the ground. */
export interface StanceCar {
  x: number;
  z: number;
  yaw: number;
  /** m/s, never negative. */
  speed: number;
  /** Yaw rate, rad/s. */
  r: number;
  /** What's under the middle of the car. */
  footing: Readonly<Footing>;
  chassis: Readonly<Pick<Chassis, "bike" | "wheelbase" | "track"> & Partial<Pick<Chassis, "massKg" | "front" | "cgHeight" | "rollFront">>>;
  spots: readonly WheelSpot[];
  /** Formula cars have shorter, stiffer travel than road cars. */
  formula?: boolean;
  /** Longitudinal acceleration, m/s² (+ speeding up forwards). */
  accel?: number;
  /** Gear-shift shunt, 0 when none. */
  shiftImpulse?: number;
}

export interface StanceProbe {
  at(x: number, z: number, out: Footing): Footing;
}

/** What touching down did. Reused: each step writes over the last one's. */
export interface Landing {
  /** The jolt through the camera, 0-1; 0 when the car didn't land. */
  jolt: number;
  /** The share of its speed the car keeps, 0-1. */
  share: number;
  /** How hard the knock was, m/s; 0 when it was too soft to be one. */
  strength: number;
}

/** Totals over some of the wheels, then their means. */
interface Group {
  count: number;
  h: number;
  rough: number;
  z: number;
}
const group = (): Group => ({ count: 0, h: 0, rough: 0, z: 0 });
const front = group();
const rear = group();
const left = group();
const right = group();
const suspensionInput: SuspensionStep = { baseY: 0, tiltP: 0, tiltR: 0, dt: 0 };
const landing: Landing = { jolt: 0, share: 1, strength: 0 };

const damp = (current: number, target: number, rate: number, dt: number) => current + (target - current) * (1 - Math.exp(-rate * dt));
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function clear(g: Group): void {
  g.count = g.h = g.rough = g.z = 0;
}
function add(g: Group, h: number, rough: number, z: number): void {
  g.count++;
  g.h += h;
  g.rough += rough;
  g.z += z;
}
function average(g: Group): void {
  if (!g.count) return;
  g.h /= g.count;
  g.rough /= g.count;
  g.z /= g.count;
}

/** Where a model's own wheels stand, `length` being the car's: the model is laid out from its tail. */
export function wheelSpots(wheels: readonly { front: boolean; r: number; node: { position: { x: number; z: number } } }[], length: number): WheelSpot[] {
  return wheels.map(({ front, r, node: { position } }) => ({ x: position.x - length / 2, z: position.z, front, r }));
}

export const wheelContacts = (wheels: number): WheelContacts => ({
  surfaces: Array.from({ length: wheels }, contact),
  height: new Float64Array(wheels), rough: new Float64Array(wheels),
  compression: new Float64Array(wheels), velocity: new Float64Array(wheels),
  spring: new Float64Array(wheels), damping: new Float64Array(wheels),
  load: new Float64Array(wheels), share: new Float64Array(wheels),
  contact: new Uint8Array(wheels), supportedWeight: 0, bottomed: false,
});

/** From the rear axle to the front one, m, or `fallback` for a car without both. */
export function axleSpan(spots: readonly WheelSpot[], fallback: number): number {
  let ahead = 0, fronts = 0, behind = 0, rears = 0;
  for (let i = 0; i < spots.length; i++) {
    if (spots[i].front) {
      ahead += spots[i].x;
      fronts++;
    } else {
      behind += spots[i].x;
      rears++;
    }
  }
  return fronts && rears ? ahead / fronts - behind / rears : fallback;
}

/**
 * The body on its springs: squats under power, dives on the brakes (about a degree and a half
 * nose-down under hard braking: a real car's dive). `accel` is in m/s².
 */
export function stepPitch(state: Pick<Stance, "pitch" | "pitchVel">, accel: number, reverse: boolean, shiftImpulse: number, dt: number): void {
  const target = clamp(accel * (reverse ? -0.0028 : 0.0028) + shiftImpulse * 0.012, -0.026, 0.018);
  state.pitchVel += ((target - state.pitch) * 140 - state.pitchVel * 14) * dt;
  state.pitch += state.pitchVel * dt;
}

/**
 * Stands the car on whatever is under its wheels, tilting with the slope, lets it fly when the
 * ground drops away and land again, and rolls the body. A `dt` of 0 puts it straight down on the
 * ground. `contacts` takes the ground under each wheel. Returns what touching down did, if it did.
 */
export function stepStance(state: Stance, contacts: WheelContacts, car: Readonly<StanceCar>, probe: StanceProbe, dt: number): Readonly<Landing> {
  const { spots, chassis, footing: under } = car;
  const { height, rough } = contacts;
  const bike = chassis.bike;
  landing.jolt = 0;
  landing.share = 1;
  landing.strength = 0;
  // the ground under each tyre, where the tyres actually are
  const c = Math.cos(car.yaw);
  const sn = Math.sin(car.yaw);
  clear(front);
  clear(rear);
  clear(left);
  clear(right);
  const moving = Math.min(1, car.speed / 4);
  for (let i = 0; i < spots.length; i++) {
    const { x, z } = spots[i];
    const wx = car.x + c * x - sn * z;
    const wz = car.z + sn * x + c * z;
    const sample = contacts.surfaces[i];
    sample.x = wx; sample.z = wz;
    const ground = probe.at(wx, wz, sample.footing);
    if (ground !== sample.footing) Object.assign(sample.footing, ground);
    const h = height[i] = ground.y;
    const bumps = rough[i] = ground.road ? 0 : roughHeight(wx, wz, ground.dry) * moving;
    add(spots[i].front ? front : rear, h, bumps, z);
    if (z < -0.01) add(left, h, bumps, z);
    else if (z > 0.01) add(right, h, bumps, z);
  }
  average(front);
  average(rear);
  average(left);
  average(right);
  const lengthwise = front.count > 0 && rear.count > 0;
  const crosswise = !bike && left.count > 0 && right.count > 0;
  const pitch = lengthwise ? Math.atan2(front.h - rear.h, axleSpan(spots, chassis.wheelbase)) : 0;
  const roll = crosswise ? Math.atan2(left.h - right.h, right.z - left.z) : 0;
  if (!dt) {
    state.tiltP = pitch;
    state.tiltR = roll;
  } else if (state.airborne) {
    // in the air the car keeps its attitude, the nose dropping slowly as it falls
    state.tiltP = damp(state.tiltP, Math.atan2(state.vy, Math.max(5, car.speed)) * 0.7, 1.6, dt);
    state.tiltR = damp(state.tiltR, 0, 1, dt);
  } else {
    state.tiltP = damp(state.tiltP, pitch, 18, dt);
    state.tiltR = damp(state.tiltR, roll, 18, dt);
  }
  // stood so no tyre is below the ground at the tilt it has now (a contact point at (x, z) on
  // the car sits x·sin(pitch) - z·sin(roll)·cos(pitch) above the car's origin)
  const sP = Math.sin(state.tiltP);
  const sR = Math.sin(state.tiltR) * Math.cos(state.tiltP);
  let y = spots.length ? -Infinity : under.y;
  for (let i = 0; i < spots.length; i++) y = Math.max(y, height[i] - (spots[i].x * sP - spots[i].z * sR));
  // in the shallows the wheels stay on the bed
  if (under.depth > 0) y = Math.max(y, WATER_Y - 0.5);
  let landingHit = 0;
  if (!dt) {
    state.y = y;
    state.vy = 0;
    state.airborne = false;
  } else {
    // where the car would be on its own momentum: if the ground falls away faster than that
    // (over a crest at speed, off a ledge), the wheels leave it and the car flies
    const free = state.y + state.vy * dt - 0.5 * G * dt * dt;
    if (y < free - (state.airborne ? 0 : 0.06)) {
      state.airborne = true;
      state.y = free;
      state.vy -= G * dt;
    } else {
      if (state.airborne) {
        // touchdown: the springs take it, the picture thumps with how hard it came down
        const hit = -state.vy;
        landing.jolt = clamp(hit / 9, 0, 1);
        landingHit = hit;
        if (hit > 6) {
          landing.share = Math.max(0.75, 1 - (hit - 6) * 0.03);
          landing.strength = hit - 4;
        }
        state.airborne = false;
      }
      // on the ground it rides the ground, and carries the ground's rise as its vertical speed
      // (rising never lags: that's what put cars into hillsides)
      state.vy = clamp(damp(state.vy, (y - state.y) / dt, 25, dt), -40, 40);
      state.y = y;
    }
  }
  const latAccel = car.speed * car.r;
  if (!state.suspension || state.suspension.prevGround.length !== spots.length) {
    if (state.suspension) resetSuspension(state.suspension, spots.length);
    else state.suspension = createSuspension(spots.length);
  }
  const suspension = state.suspension;
  suspensionInput.baseY = state.y;
  suspensionInput.tiltP = state.tiltP;
  suspensionInput.tiltR = state.tiltR;
  suspensionInput.accel = car.accel ?? 0;
  suspensionInput.latAccel = latAccel;
  suspensionInput.shiftImpulse = car.shiftImpulse ?? 0;
  suspensionInput.airborne = state.airborne;
  suspensionInput.landingHit = landingHit;
  suspensionInput.dt = dt;
  stepSuspension(suspension, contacts, spots, car.chassis, car.formula ?? false, suspensionInput);
  state.pitch = suspension.pitch;
  state.pitchVel = suspension.pitchVel;
  state.heave.value = suspension.height;
  state.heave.velocity = suspension.vy;
  // (the legacy bump springs stay for callers that write them; the main heave/pitch/roll covers them)
  stepSpring(state.bumpPitch, 0, dt, 0.055);
  stepSpring(state.bumpRoll, 0, dt, 0.045);
  if (bike) {
    // a bike leans into the bend
    const rollTarget = Math.atan(latAccel / G);
    state.roll = dt ? damp(state.roll, rollTarget, 6, dt) : rollTarget;
  } else {
    state.roll = suspension.roll;
  }
  return landing;
}
