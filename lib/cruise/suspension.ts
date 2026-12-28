export interface Spring {
  value: number;
  velocity: number;
}

const G = 9.81;

/** Small undulations below the terrain mesh's spacing, sampled at each wheel. */
export function roughHeight(x: number, z: number, dry: number): number {
  const amplitude = 0.025 + 0.05 * Math.min(1, Math.max(0, dry));
  return amplitude * (Math.sin(x * 0.91 + z * 0.43) * 0.55 + Math.sin(x * 1.73 - z * 1.21) * 0.3 + Math.sin(x * 0.37 + z * 1.03) * 0.15);
}

export function stepSpring(s: Spring, target: number, dt: number, limit: number): void {
  const steps = Math.max(1, Math.ceil(dt * 240));
  const h = Math.min(0.1, Math.max(0, dt)) / steps;
  target = Math.max(-limit, Math.min(limit, target));
  for (let i = 0; i < steps; i++) {
    s.velocity += ((target - s.value) * 120 - s.velocity * 15) * h;
    s.value += s.velocity * h;
    if (Math.abs(s.value) > limit) {
      s.value = Math.sign(s.value) * limit;
      s.velocity = 0;
    }
  }
}

/** Grip lost briefly when the springs unload, capped well short of losing contact. */
export const bumpContact = (velocity: number, speed: number) => 1 - Math.min(0.12, Math.abs(velocity) * 0.18) * Math.min(1, Math.abs(speed) / 12);

export function cameraSway(time: number, speed: number, loose: boolean): [number, number] {
  const amplitude = (loose ? 0.0009 : 0.00025) * Math.min(1, (Math.abs(speed) / 28) ** 2);
  return [amplitude * Math.sin(time * 4.1), amplitude * 0.6 * Math.sin(time * 3.3 + 1.3)];
}

/** What a wheel's suspension is doing right now, in the wheels' own order. */
export interface WheelSamples {
  /** The ground under each tyre (without the small bumps), m. */
  height: Float64Array;
  /** The small bumps on top of that, m. */
  rough: Float64Array;
  /** Compression from static ride height, m: + compressed, - drooping. */
  compression: Float64Array;
  /** Vertical velocity of the wheel relative to the body, m/s: + compressing. */
  velocity: Float64Array;
  /** Total force from the spring and bump stop, N (the static corner load at rest). */
  spring: Float64Array;
  /** Damper force, N: + pushing the body up, - pulling it down. */
  damping: Float64Array;
  /** Normal load on the tyre, N: spring, damping and anti-roll forces together, never negative. */
  load: Float64Array;
  /** Share of the supported weight on this tyre, 0-1. */
  share: Float64Array;
  /** 1 while the tyre is touching the ground, 0 while it hangs or flies. */
  contact: Uint8Array;
  /** Total load carried by the tyres touching the ground, N. */
  supportedWeight: number;
  /** A bump stop was hit hard this step. */
  bottomed: boolean;
}

export interface WheelSpotLike {
  x: number;
  z: number;
  front: boolean;
  r?: number;
}

export interface SuspensionChassis {
  massKg?: number;
  front?: number;
  cgHeight?: number;
  bike: boolean;
  wheelbase?: number;
  track?: number;
  rollFront?: number;
}

export type VehicleClass = "road" | "formula" | "bike";

/** Natural frequency bounds and nominal value for each class, rad/s. */
export const SUSPENSION_FREQUENCY: Record<VehicleClass, readonly [number, number, number]> = {
  road: [8.4, 12.0, 10.0],
  formula: [15.0, 21.0, 18.0],
  bike: [9.5, 14.0, 11.5],
};

/** Compression and rebound damping ratios for each class. */
export const SUSPENSION_DAMPING: Record<VehicleClass, readonly [number, number]> = {
  road: [0.38, 0.76],
  formula: [0.45, 0.90],
  bike: [0.40, 0.80],
};

/** Total suspension travel, m: road cars have more than formula cars and bikes. */
export const SUSPENSION_TRAVEL = { road: 0.095, formula: 0.05, bike: 0.05 } as const;

/** Spring, damper and travel of one corner, from the mass it carries and the class's frequency bound. */
export interface CornerSuspension {
  /** Sprung mass carried by this corner, kg. */
  mass: number;
  /** Load on this corner at rest, N. */
  staticLoad: number;
  /** Spring rate, N/m. */
  k: number;
  /** Damper rate in compression, N/(m/s). */
  dampingCompression: number;
  /** Damper rate in rebound, N/(m/s). */
  dampingRebound: number;
  /** Total wheel travel, m. */
  travel: number;
  /** Travel available in bump (compression), m. */
  bumpTravel: number;
  /** Travel available in droop (extension), m. */
  droopTravel: number;
  /** Compression at which the progressive bump stop starts, m. */
  bumpStart: number;
  /** Extra stiffness multiple of `k` at the end of bump travel. */
  bumpRate: number;
}

export interface SuspensionConfig {
  vehicleClass: VehicleClass;
  /** Natural frequency in roll/heave, rad/s. */
  omega: number;
  dampingRatioCompression: number;
  dampingRatioRebound: number;
  sprungMass: number;
  weight: number;
  frontShare: number;
  cgHeight: number;
  rollFront: number;
  bike: boolean;
  formula: boolean;
  wheelbase: number;
  track: number;
  /** Inertia of the sprung body about its pitch and roll axes, kg m². */
  pitchInertia: number;
  rollInertia: number;
  /** The static load centroid relative to the car's origin, m. */
  cgX: number;
  cgZ: number;
  corners: CornerSuspension[];
  /** Anti-roll bar rate per corner, N/m of left-right compression difference. */
  antiRoll: Float64Array;
  /** The opposite wheel on the same axle, or -1. */
  partner: Int16Array;
  /* The geometry and chassis the config was built from, so changes rebuild it without allocating. */
  massCheck: number;
  frontCheck: number;
  cgCheck: number;
  wheelbaseCheck: number;
  trackCheck: number;
  rollFrontCheck: number;
  bikeCheck: boolean;
  formulaCheck: boolean;
  spotX: Float64Array;
  spotZ: Float64Array;
  spotFront: Uint8Array;
}

/** The sprung body's state on its suspension. Angles in radians, heights in m. */
export interface SuspensionState {
  /** Height of the body reference plane at the car's origin relative to its support plane, m. */
  height: number;
  vy: number;
  /** Body pitch relative to the ground's slope, + nose up. */
  pitch: number;
  pitchVel: number;
  /** Body roll relative to the ground's slope, + right side down. */
  roll: number;
  rollVel: number;
  /** Set once the suspension has been stood on the ground. */
  ready: boolean;
  config: SuspensionConfig | null;
  /** Effective ground height sampled under each wheel last step, for road velocity. */
  prevGround: Float64Array;
  groundVel: Float64Array;
  workComp: Float64Array;
  workDot: Float64Array;
  workSpring: Float64Array;
  workDamp: Float64Array;
  workLoad: Float64Array;
  workContact: Uint8Array;
  /** Set when the body hit a bump stop hard this step. */
  bottomed: boolean;
}

export function createSuspension(wheels = 4): SuspensionState {
  return {
    height: 0, vy: 0, pitch: 0, pitchVel: 0, roll: 0, rollVel: 0, ready: false, config: null,
    prevGround: new Float64Array(wheels), groundVel: new Float64Array(wheels),
    workComp: new Float64Array(wheels), workDot: new Float64Array(wheels), workSpring: new Float64Array(wheels),
    workDamp: new Float64Array(wheels), workLoad: new Float64Array(wheels), workContact: new Uint8Array(wheels),
    bottomed: false,
  };
}

function allocate(s: SuspensionState, wheels: number): void {
  if (s.prevGround.length === wheels) return;
  s.prevGround = new Float64Array(wheels);
  s.groundVel = new Float64Array(wheels);
  s.workComp = new Float64Array(wheels);
  s.workDot = new Float64Array(wheels);
  s.workSpring = new Float64Array(wheels);
  s.workDamp = new Float64Array(wheels);
  s.workLoad = new Float64Array(wheels);
  s.workContact = new Uint8Array(wheels);
}

export function resetSuspension(s: SuspensionState, wheels = s.prevGround.length): void {
  s.height = 0; s.vy = 0; s.pitch = 0; s.pitchVel = 0; s.roll = 0; s.rollVel = 0;
  s.ready = false; s.bottomed = false; s.config = null;
  allocate(s, wheels);
  s.prevGround.fill(0);
  s.groundVel.fill(0);
  s.workComp.fill(0);
  s.workDot.fill(0);
  s.workSpring.fill(0);
  s.workDamp.fill(0);
  s.workLoad.fill(0);
  s.workContact.fill(0);
}

const MAX_SUBSTEP = 1 / 240;
const ARB_FACTOR = 0.22;

function positive(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) && (value as number) > 0 ? (value as number) : fallback;
}

function fraction(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value as number)) : fallback;
}

export function suspensionClass(chassis: Readonly<SuspensionChassis>, formula = false): VehicleClass {
  if (chassis.bike) return "bike";
  if (formula) return "formula";
  const cg = chassis.cgHeight;
  return Number.isFinite(cg) && (cg as number) > 0 && (cg as number) <= 0.36 ? "formula" : "road";
}

export function suspensionTravel(chassis: Readonly<SuspensionChassis>, formula = false): number {
  return SUSPENSION_TRAVEL[suspensionClass(chassis, formula)];
}

/**
 * Turns the car's static weight and wheel positions into per-corner springs and dampers. The
 * spring rate comes from the sprung mass on that corner and a natural frequency bounded for the
 * vehicle class; damping is split between compression and rebound; travel is split into bump
 * and droop with a progressive bump stop.
 */
export function buildSuspension(spots: readonly WheelSpotLike[], chassis: Readonly<SuspensionChassis>, formula = false): SuspensionConfig {
  const n = spots.length;
  const kind = suspensionClass(chassis, formula);
  const [fMin, fMax, fNom] = SUSPENSION_FREQUENCY[kind];
  const omega = Math.max(fMin, Math.min(fMax, fNom));
  const [zc, zr] = SUSPENSION_DAMPING[kind];
  const mass = positive(chassis.massKg, 1500);
  const frontShare = fraction(chassis.front, 0.5);
  const bike = !!chassis.bike;
  const cgHeight = positive(chassis.cgHeight, bike ? 0.72 : kind === "formula" ? 0.30 : 0.50);
  const rollFront = fraction(chassis.rollFront, 0.5);
  const wheelbase = positive(chassis.wheelbase, 2.5);
  const track = positive(chassis.track, bike ? 0.6 : 1.5);
  const weight = mass * G;
  const travel = SUSPENSION_TRAVEL[kind];
  const bumpTravel = travel * 0.35;
  const droopTravel = travel * 0.65;
  const bumpStart = bumpTravel * 0.62;
  // Short-travel forks need enough stop force to carry the other axle's
  // weight under hard braking before they run out of stroke.
  const bumpRate = Math.max(2, (G / (omega * omega) - bumpTravel) / (bumpTravel - bumpStart));
  let frontCount = 0;
  for (let i = 0; i < n; i++) if (spots[i].front) frontCount++;
  const rearCount = n - frontCount;
  const corners: CornerSuspension[] = [];
  let cgX = 0;
  let cgZ = 0;
  for (let i = 0; i < n; i++) {
    const w = spots[i];
    const share = w.front
      ? frontCount ? frontShare / frontCount : 1 / Math.max(1, n)
      : rearCount ? (1 - frontShare) / rearCount : 1 / Math.max(1, n);
    const cornerMass = mass * share;
    const staticLoad = cornerMass * G;
    const k = cornerMass * omega * omega;
    const critical = 2 * Math.sqrt(k * cornerMass);
    corners.push({
      mass: cornerMass, staticLoad, k,
      dampingCompression: critical * zc,
      dampingRebound: critical * zr,
      travel, bumpTravel, droopTravel, bumpStart, bumpRate,
    });
    cgX += cornerMass * w.x;
    cgZ += cornerMass * w.z;
  }
  if (mass > 0) {
    cgX /= mass;
    cgZ /= mass;
  }
  let pitchInertia = 0;
  let rollInertia = 0;
  for (let i = 0; i < n; i++) {
    const cornerMass = corners[i].mass;
    const x = spots[i].x - cgX;
    const z = spots[i].z - cgZ;
    pitchInertia += cornerMass * x * x;
    rollInertia += cornerMass * z * z;
  }
  if (!(pitchInertia > mass * 0.05)) pitchInertia = (mass * wheelbase * wheelbase) / 12;
  if (!(rollInertia > mass * 0.05)) rollInertia = (mass * track * track) / 12;
  const partner = new Int16Array(n).fill(-1);
  const antiRoll = new Float64Array(n);
  if (!bike) {
    for (let i = 0; i < n; i++) {
      const w = spots[i];
      let best = -1;
      let bestDistance = Infinity;
      for (let j = 0; j < n; j++) {
        if (j === i || spots[j].front !== w.front) continue;
        if (Math.sign(spots[j].z) === Math.sign(w.z) || Math.abs(w.z) < 0.02) continue;
        const distance = Math.abs(spots[j].z - w.z);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = j;
        }
      }
      partner[i] = best;
      if (best >= 0) {
        const rollShare = w.front ? rollFront : 1 - rollFront;
        const averageK = (corners[i].k + corners[best].k) * 0.5;
        antiRoll[i] = averageK * ARB_FACTOR * Math.max(0.05, rollShare);
      }
    }
  }
  const spotX = new Float64Array(n);
  const spotZ = new Float64Array(n);
  const spotFront = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    spotX[i] = spots[i].x;
    spotZ[i] = spots[i].z;
    spotFront[i] = spots[i].front ? 1 : 0;
  }
  return {
    vehicleClass: kind, omega, dampingRatioCompression: zc, dampingRatioRebound: zr,
    sprungMass: mass, weight, frontShare, cgHeight, rollFront, bike, formula: kind === "formula",
    wheelbase, track, pitchInertia, rollInertia, cgX, cgZ, corners, antiRoll, partner,
    massCheck: mass, frontCheck: frontShare, cgCheck: cgHeight, wheelbaseCheck: wheelbase,
    trackCheck: track, rollFrontCheck: rollFront, bikeCheck: bike, formulaCheck: kind === "formula",
    spotX, spotZ, spotFront,
  };
}

function matches(
  c: SuspensionConfig,
  spots: readonly WheelSpotLike[],
  mass: number,
  front: number,
  cgHeight: number,
  wheelbase: number,
  track: number,
  rollFront: number,
  bike: boolean,
  kind: VehicleClass,
): boolean {
  if (c.corners.length !== spots.length) return false;
  if (c.vehicleClass !== kind || c.massCheck !== mass || c.frontCheck !== front || c.cgCheck !== cgHeight) return false;
  if (c.wheelbaseCheck !== wheelbase || c.trackCheck !== track || c.rollFrontCheck !== rollFront) return false;
  if (c.bikeCheck !== bike || c.formulaCheck !== (kind === "formula")) return false;
  for (let i = 0; i < spots.length; i++) {
    if (c.spotX[i] !== spots[i].x || c.spotZ[i] !== spots[i].z || c.spotFront[i] !== (spots[i].front ? 1 : 0)) return false;
  }
  return true;
}

function ensureConfig(s: SuspensionState, contacts: WheelSamples, spots: readonly WheelSpotLike[], chassis: Readonly<SuspensionChassis>, formula: boolean): SuspensionConfig {
  allocate(s, spots.length);
  const kind = suspensionClass(chassis, formula);
  const bike = !!chassis.bike;
  const mass = positive(chassis.massKg, 1500);
  const front = fraction(chassis.front, 0.5);
  const cgHeight = positive(chassis.cgHeight, bike ? 0.72 : kind === "formula" ? 0.30 : 0.50);
  const wheelbase = positive(chassis.wheelbase, 2.5);
  const track = positive(chassis.track, bike ? 0.6 : 1.5);
  const rollFront = fraction(chassis.rollFront, 0.5);
  let cfg = s.config;
  if (!cfg || !matches(cfg, spots, mass, front, cgHeight, wheelbase, track, rollFront, bike, kind)) {
    cfg = buildSuspension(spots, chassis, formula);
    s.config = cfg;
    s.height = 0; s.vy = 0; s.pitch = 0; s.pitchVel = 0; s.roll = 0; s.rollVel = 0;
    s.ready = false;
    s.prevGround.fill(0);
    s.groundVel.fill(0);
  }
  const n = spots.length;
  if (contacts.compression.length !== n) {
    contacts.compression = new Float64Array(n);
    contacts.velocity = new Float64Array(n);
    contacts.spring = new Float64Array(n);
    contacts.damping = new Float64Array(n);
    contacts.load = new Float64Array(n);
    contacts.share = new Float64Array(n);
    contacts.contact = new Uint8Array(n);
  }
  return cfg;
}

export interface SuspensionStep {
  /** Height of the support plane at the car's origin, m. */
  baseY: number;
  /** Ground tilt smoothed for the car body, rad. */
  tiltP: number;
  tiltR: number;
  /** Longitudinal acceleration, m/s² (+ speeding up forwards). */
  accel?: number;
  /** Lateral acceleration, m/s². */
  latAccel?: number;
  /** Gear-shift shunt, 0 when none. */
  shiftImpulse?: number;
  /** The whole car is off the ground. */
  airborne?: boolean;
  /** Downward speed at touchdown, m/s; 0 when not landing. */
  landingHit?: number;
  dt: number;
}

/**
 * Steps the sprung body and each corner's suspension: progressive springs, separate compression
 * and rebound dampers, bump stops, droop limits and anti-roll bars, with small substeps so it is
 * stable at any frame rate. Writes compression, velocity, spring/damper forces, load, contact and
 * normalised share into `contacts`.
 */
export function stepSuspension(
  s: SuspensionState,
  contacts: WheelSamples,
  spots: readonly WheelSpotLike[],
  chassis: Readonly<SuspensionChassis>,
  formula: boolean,
  input: SuspensionStep,
): void {
  const cfg = ensureConfig(s, contacts, spots, chassis, formula);
  const n = spots.length;
  const dt = input.dt;
  s.bottomed = false;
  contacts.bottomed = false;
  if (!n) {
    contacts.supportedWeight = 0;
    return;
  }
  if (!(dt > 0)) {
    s.height = 0; s.vy = 0; s.pitch = 0; s.pitchVel = 0; s.roll = 0; s.rollVel = 0;
    s.ready = true;
    const airborne = Boolean(input.airborne);
    let supported = 0;
    for (let i = 0; i < n; i++) {
      const corner = cfg.corners[i];
      const eff = contacts.height[i] + contacts.rough[i] - input.baseY;
      const contact = airborne ? 0 : 1;
      contacts.compression[i] = contact ? 0 : -corner.droopTravel;
      contacts.velocity[i] = 0;
      contacts.spring[i] = contact ? corner.staticLoad : 0;
      contacts.damping[i] = 0;
      contacts.load[i] = contact ? corner.staticLoad : 0;
      contacts.contact[i] = contact;
      supported += contacts.load[i];
      s.prevGround[i] = eff;
      s.groundVel[i] = 0;
    }
    for (let i = 0; i < n; i++) contacts.share[i] = supported > 1e-6 ? contacts.load[i] / supported : 0;
    contacts.supportedWeight = supported;
    return;
  }
  if (input.airborne) {
    const relax = 1 - Math.exp(-24 * dt);
    const settle = 1 - Math.exp(-6 * dt);
    const angular = Math.exp(-4 * dt);
    s.height += (0 - s.height) * settle;
    s.vy = 0;
    s.pitch += (0 - s.pitch) * settle;
    s.pitchVel *= angular;
    s.roll += (0 - s.roll) * settle;
    s.rollVel *= angular;
    s.ready = true;
    for (let i = 0; i < n; i++) {
      const corner = cfg.corners[i];
      const target = -corner.droopTravel;
      const previous = contacts.compression[i];
      const next = previous + (target - previous) * relax;
      contacts.compression[i] = next;
      contacts.velocity[i] = (next - previous) / dt;
      contacts.spring[i] = 0;
      contacts.damping[i] = 0;
      contacts.load[i] = 0;
      contacts.share[i] = 0;
      contacts.contact[i] = 0;
      // The gap below a flying car is not damper travel.
      s.prevGround[i] = 0;
      s.groundVel[i] = 0;
    }
    contacts.supportedWeight = 0;
    return;
  }
  const mass = cfg.sprungMass;
  const bike = cfg.bike;
  const tiltP = input.tiltP;
  const tiltR = input.tiltR;
  // Measure road motion relative to the moving support plane.
  if (!s.ready) {
    s.height = 0; s.vy = 0; s.pitch = 0; s.pitchVel = 0; s.roll = 0; s.rollVel = 0;
    s.ready = true;
    for (let i = 0; i < n; i++) {
      s.prevGround[i] = contacts.height[i] + contacts.rough[i] - input.baseY;
      s.groundVel[i] = 0;
    }
  }
  const landingHit = input.landingHit ?? 0;
  if (landingHit > 0) {
    const hit = Math.min(30, landingHit);
    s.vy -= hit * 0.5;
    s.pitchVel -= Math.min(0.6, hit * 0.04);
  }
  const shiftImpulse = input.shiftImpulse ?? 0;
  if (shiftImpulse) s.pitchVel += shiftImpulse * 0.05;
  const groundVel = s.groundVel;
  for (let i = 0; i < n; i++) {
    const eff = contacts.height[i] + contacts.rough[i] - input.baseY;
    if (landingHit > 0) s.prevGround[i] = eff;
    const raw = (eff - s.prevGround[i]) / dt;
    groundVel[i] = Number.isFinite(raw) ? Math.max(-80, Math.min(80, raw)) : 0;
  }
  const accel = input.accel ?? 0;
  const latAccel = input.latAccel ?? 0;
  const externalPitch = mass * accel * cfg.cgHeight;
  const externalRoll = -mass * latAccel * cfg.cgHeight;
  const steps = Math.max(1, Math.ceil(dt / MAX_SUBSTEP - 1e-9));
  const h = dt / steps;
  // Sample once more after integration so loads match the final pose.
  for (let step = 0; step <= steps; step++) {
    const t = Math.min(step + 1, steps) * h;
    const pitchTotal = tiltP + s.pitch;
    const rollTotal = tiltR + s.roll;
    const sinP0 = Math.sin(tiltP);
    const cosP0 = Math.cos(tiltP);
    const sinR0 = Math.sin(tiltR);
    const sinP = Math.sin(pitchTotal);
    const cosP = Math.cos(pitchTotal);
    const sinR = Math.sin(rollTotal);
    const cosR = Math.cos(rollTotal);
    const rootAnchor = cfg.cgX * sinP0 - cfg.cgZ * sinR0 * cosP0;
    for (let i = 0; i < n; i++) {
      const spot = spots[i];
      const corner = cfg.corners[i];
      const ground = t >= dt ? contacts.height[i] + contacts.rough[i] - input.baseY : s.prevGround[i] + groundVel[i] * t;
      const armX = spot.x - cfg.cgX;
      const armZ = spot.z - cfg.cgZ;
      const plane = s.height + rootAnchor + armX * sinP - armZ * sinR * cosP;
      const raw = ground - plane;
      if (raw >= -corner.droopTravel) {
        const compression = raw > corner.bumpTravel ? corner.bumpTravel : raw;
        const pitchDeriv = armX * cosP + armZ * sinR * sinP;
        const rollDeriv = -armZ * cosR * cosP;
        const bodyVel = s.vy + pitchDeriv * s.pitchVel + rollDeriv * s.rollVel;
        const dot = groundVel[i] - bodyVel;
        s.workComp[i] = compression;
        s.workDot[i] = Number.isFinite(dot) ? dot : 0;
        s.workContact[i] = 1;
      } else {
        s.workComp[i] = -corner.droopTravel;
        s.workDot[i] = 0;
        s.workContact[i] = 0;
      }
    }
    let vertical = 0;
    let pitchMoment = externalPitch;
    let rollMoment = externalRoll;
    for (let i = 0; i < n; i++) {
      const spot = spots[i];
      const corner = cfg.corners[i];
      let load = 0;
      let springForce = 0;
      let dampingForce = 0;
      if (s.workContact[i]) {
        const c = s.workComp[i];
        const dot = s.workDot[i];
        springForce = corner.staticLoad + corner.k * c;
        if (c > corner.bumpStart) {
          const over = c - corner.bumpStart;
          const span = Math.max(1e-4, corner.bumpTravel - corner.bumpStart);
          springForce += corner.k * corner.bumpRate * over * over / span;
        }
        dampingForce = dot >= 0 ? corner.dampingCompression * dot : corner.dampingRebound * dot;
        let antiRoll = 0;
        const partner = cfg.partner[i];
        if (partner >= 0) {
          const other = s.workContact[partner] ? s.workComp[partner] : -cfg.corners[partner].droopTravel;
          antiRoll = cfg.antiRoll[i] * (c - other);
        }
        load = springForce + dampingForce + antiRoll;
        if (!(load > 0)) load = 0;
      }
      s.workSpring[i] = springForce;
      s.workDamp[i] = dampingForce;
      s.workLoad[i] = load;
      const dF = load - corner.staticLoad;
      vertical += dF;
      pitchMoment += (spot.x - cfg.cgX) * dF;
      rollMoment += -(spot.z - cfg.cgZ) * dF;
    }
    if (step === steps) break;
    s.vy += (vertical / mass) * h;
    s.height += s.vy * h;
    s.pitchVel += (pitchMoment / cfg.pitchInertia) * h;
    s.pitch += s.pitchVel * h;
    if (!bike) {
      s.rollVel += (rollMoment / cfg.rollInertia) * h;
      s.roll += s.rollVel * h;
    } else {
      s.roll = 0;
      s.rollVel = 0;
    }
    // Hard bump-stop guard: never let the body sink below the bump stop at any wheel.
    let rise = 0;
    const guardPitch = tiltP + s.pitch;
    const guardRoll = tiltR + s.roll;
    const guardSinP = Math.sin(guardPitch);
    const guardCosP = Math.cos(guardPitch);
    const guardSinR = Math.sin(guardRoll);
    const guardAnchor = cfg.cgX * sinP0 - cfg.cgZ * sinR0 * cosP0;
    for (let i = 0; i < n; i++) {
      const spot = spots[i];
      const ground = t >= dt ? contacts.height[i] + contacts.rough[i] - input.baseY : s.prevGround[i] + groundVel[i] * t;
      const armX = spot.x - cfg.cgX;
      const armZ = spot.z - cfg.cgZ;
      const plane = s.height + guardAnchor + armX * guardSinP - armZ * guardSinR * guardCosP;
      const excess = ground - plane - cfg.corners[i].bumpTravel;
      if (excess > rise) rise = excess;
    }
    if (rise > 0) {
      s.height += rise;
      if (s.vy < 0) s.vy = 0;
      if (rise > 1e-4) s.bottomed = true;
    }
    if (!Number.isFinite(s.height) || !Number.isFinite(s.vy) || !Number.isFinite(s.pitch) || !Number.isFinite(s.roll)) {
      s.height = 0; s.vy = 0; s.pitch = 0; s.pitchVel = 0; s.roll = 0; s.rollVel = 0;
    }
    const pitchLimit = bike ? Math.min(0.15, SUSPENSION_TRAVEL.bike / cfg.wheelbase) : 0.15;
    const rollLimit = 0.12;
    if (s.pitch > pitchLimit) { s.pitch = pitchLimit; if (s.pitchVel > 0) s.pitchVel = 0; }
    else if (s.pitch < -pitchLimit) { s.pitch = -pitchLimit; if (s.pitchVel < 0) s.pitchVel = 0; }
    if (s.roll > rollLimit) { s.roll = rollLimit; if (s.rollVel > 0) s.rollVel = 0; }
    else if (s.roll < -rollLimit) { s.roll = -rollLimit; if (s.rollVel < 0) s.rollVel = 0; }
  }
  let supported = 0;
  for (let i = 0; i < n; i++) {
    contacts.compression[i] = s.workComp[i];
    contacts.velocity[i] = s.workDot[i];
    contacts.spring[i] = s.workSpring[i];
    contacts.damping[i] = s.workDamp[i];
    contacts.load[i] = s.workLoad[i];
    contacts.contact[i] = s.workContact[i];
    supported += s.workLoad[i];
    s.prevGround[i] = contacts.height[i] + contacts.rough[i] - input.baseY;
  }
  contacts.supportedWeight = supported;
  for (let i = 0; i < n; i++) contacts.share[i] = supported > 1e-6 ? contacts.load[i] / supported : 0;
  contacts.bottomed = s.bottomed;
}
