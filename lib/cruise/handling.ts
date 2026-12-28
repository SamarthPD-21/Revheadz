import type { VehicleConfig } from "../vehicles/types";
import { ALONG_BRAKE, ALONG_DRIVE, LOAD_SENSITIVITY, axle, capacities, lateralPeak, relaxSlip, type Axle } from "./axle";
import { roadModel, specOf } from "./specs";

const G = 9.81;

export interface Aids {
  /** Anti-lock brakes. */
  abs: boolean;
  /** Traction control: eases the power off as the driven wheels start to spin. */
  tc: boolean;
  /** Stability control: brakes single wheels to stop the car rotating more than it's steered. */
  esc: boolean;
}

export interface Chassis {
  /** With the driver, kg. */
  massKg: number;
  /** Front to rear axle, m. */
  wheelbase: number;
  /** Share of the weight on the front axle. */
  front: number;
  /** Share of the drive at the rear wheels (1 rear-drive, ~0.6 all-wheel drive). */
  rearDrive: number;
  bike: boolean;
  /** The tyres' grip on dry tarmac, as a friction coefficient (about the car's skidpad g). */
  tyre: number;
  /** How well those tyres do on loose ground (grass, dirt): a rally car's best, slicks are hopeless. */
  offRoad: number;
  /** Aerodynamic downforce, N per (m/s)²: grip that grows with speed (wings, floors). */
  downforce: number;
  /** Height of the centre of mass, m: how much weight shifts back under power, forward on the brakes. */
  cgHeight: number;
  /** The driver aids the car was built with. */
  aids: Aids;
  /**
   * Understeer built into the suspension (roll steer and compliance), rad of steering lost per
   * m/s² of cornering: a nose-heavy saloon has a lot, a mid-engined car very little.
   */
  compliance: number;
  /** Share of the weight thrown sideways in a bend that the front axle takes (its roll stiffness share). */
  rollFront: number;
  /** Distance between the left and right tyres, m. */
  track: number;
  /** An open differential lets the unloaded inside wheel spin away the power out of a bend. */
  diff: "open" | "lsd";
  /**
   * The tyre rating is raised to hold the skidpad figure through a bend's weight transfer;
   * pulling away and braking in a straight line don't have that transfer, so they use this
   * share of it (the tyre's own straight-line grip).
   */
  along: number;
}

/** Engine behind the driver, ahead of the rear axle; and hung out behind it (911s). */
const MID_ENGINED = new Set(["ferrari_f40", "v10_supercar", "aventador_svj", "pagani_zonda", "bugatti_chiron", "gt_racer", "audi_r8_v10", "corvette_z06", "rotary_twin"]);
const REAR_ENGINED = new Set(["porsche_gt3rs", "flat6_sports"]);
/** Heavier front-engined saloons, muscle cars and hatches: set up to push wide. */
const PUSHY = new Set(["subaru_sti", "jdm_i6_turbo", "amg_c63", "bmw_m3_e46", "twin_turbo_i6", "hot_hatch", "hellcat", "mustang_gt", "muscle_v8", "v12_gt"]);
/** Built with an open differential. */
const OPEN_DIFF = new Set(["flat6_sports", "muscle_v8", "jdm_i6_turbo"]);
/** Tyres by body: [off-road, downforce]. */
const BODY: Record<string, [number, number]> = {
  formula: [0.45, 3.4],
  gtcar: [0.6, 1.0],
  supercar: [0.7, 0.2],
  gt: [0.75, 0.1],
  sport: [0.8, 0.05],
  coupe: [0.85, 0],
  hatch: [0.95, 0],
  muscle: [0.85, 0],
  rally: [1.45, 0.05],
  superbike: [0.7, 0],
  cruiser: [0.9, 0],
};

export function chassisOf(cfg: VehicleConfig, lengthM: number): Chassis {
  const bike = cfg.type === "bike";
  const spec = specOf(cfg);
  const [offRoad, downforce] = BODY[cfg.ui.silhouette] ?? [0.85, 0];
  const balance = balanceOf(cfg, spec.front, spec.drive === "awd", bike, spec.dims?.[1]);
  const cgHeight = bike ? 0.72 : cfg.ui.silhouette === "formula" ? 0.3 : 0.5;
  const massKg = roadModel(cfg).massKg;
  // the tyres are rated so that, with the weight thrown across in a bend, the car still holds
  // its real skidpad figure (that weight transfer costs every car a little grip)
  const g0 = spec.g - downforce * 0.03;
  const probe = { bike, track: balance.track, massKg, cgHeight } as Chassis;
  const ayAtLimit = spec.g * G;
  const lossF = lateralLoss(probe, ayAtLimit, massKg * G * spec.front, balance.rollFront);
  const lossR = lateralLoss(probe, ayAtLimit, massKg * G * (1 - spec.front), 1 - balance.rollFront);
  const kept = spec.front * lossF + (1 - spec.front) * lossR;
  return {
    massKg,
    wheelbase: bike ? 1.45 : (spec.dims?.[3] ?? Math.min(3.0, Math.max(2.3, lengthM * 0.6))),
    front: spec.front,
    rearDrive: spec.drive === "awd" ? 0.6 : 1,
    bike,
    // (the skidpad figure includes a little downforce on the cars that have it)
    tyre: bike ? g0 : g0 / (kept * 0.97),
    along: bike ? 1 : kept * 0.97,
    offRoad,
    downforce,
    cgHeight,
    aids: { abs: spec.abs, tc: spec.tc, esc: spec.esc },
    ...balance,
  };
}

/**
 * How a car is set up to behave in a bend. Engine position sets most of it: a nose-heavy car
 * is given understeer (roll steer and a stiffer front, so it runs wide before it spins),
 * mid-engined cars are close to neutral, a 911 sits between, and a single-seater is sharp.
 * All-wheel drive adds a little push.
 */
function balanceOf(cfg: VehicleConfig, front: number, awd: boolean, bike: boolean, width?: number) {
  const formula = cfg.ui.silhouette === "formula";
  void front;
  const layout = formula ? "formula" : MID_ENGINED.has(cfg.id) ? "mid" : REAR_ENGINED.has(cfg.id) ? "rear" : "front";
  // degrees of extra steering per g of cornering, from the suspension alone (the tyres add ~1 more)
  const usDeg = bike ? 0 : layout === "formula" ? 0.1 : layout === "mid" ? 0.35 : layout === "rear" ? 0.75 : PUSHY.has(cfg.id) ? 2.1 : 1.2;
  return {
    compliance: ((usDeg + (awd && !bike ? 0.4 : 0)) / 57.3) / G,
    rollFront: layout === "front" ? (PUSHY.has(cfg.id) ? 0.62 : 0.58) : layout === "rear" ? 0.56 : 0.5,
    track: bike ? 0 : (width ?? 1.85) * 0.85,
    diff: OPEN_DIFF.has(cfg.id) ? ("open" as const) : ("lsd" as const),
  };
}

/**
 * How much grip an axle keeps when a bend throws `ay` m/s² of weight onto its outer tyre:
 * the outer tyre gains less grip than the inner one loses.
 */
function lateralLoss(c: Chassis, ay: number, axleLoad: number, share: number): number {
  if (c.bike || c.track <= 0 || axleLoad <= 0) return 1;
  const shift = (c.massKg * Math.abs(ay) * c.cgHeight * share) / c.track; // N moved across the axle
  const r = Math.min(0.9, shift / axleLoad);
  return Math.max(0.6, 1 - 4 * LOAD_SENSITIVITY * r * r);
}

/**
 * The most force the driven wheels can put down before they spin, N: grip times the weight on
 * them. Weight moves onto the rear under power and up a hill (good for a rear-drive car); an
 * all-wheel-drive car has all four. Downforce adds to it at speed. A bike can't pull harder
 * than the point where its front wheel lifts.
 */
export function tractionLimit(c: Chassis, mu: number, accel: number, grade: number, v: number, ay = 0): number {
  const transfer = ((accel / G + grade) * c.cgHeight) / c.wheelbase; // share of the weight that moves back
  const share = c.rearDrive < 1 ? 1 : Math.min(c.bike ? 1 : 0.9, Math.max(0.25, 1 - c.front + transfer));
  const load = (c.massKg * G) / Math.sqrt(1 + grade * grade) + c.downforce * v * v;
  let grip = mu * (c.along ?? 1) * ALONG_DRIVE * load * share;
  // an open diff sends no more to the outer wheel than the unloaded inner one can take
  if (c.diff === "open" && !c.bike && c.track > 0 && c.rearDrive === 1) {
    const axle = load * share;
    const shift = (c.massKg * Math.abs(ay) * c.cgHeight * (1 - c.rollFront)) / c.track;
    grip = Math.min(grip, mu * (c.along ?? 1) * ALONG_DRIVE * 2 * Math.max(0.1 * axle, axle / 2 - shift));
  }
  return c.bike ? Math.min(grip, (c.massKg * G * c.wheelbase * c.front) / c.cgHeight) : grip;
}

/** Loose ground favours tread and compliance rather than a slick tyre's tarmac rating. */
export function surfaceGrip(c: Chassis, mu: number, loose: boolean): number {
  return loose ? mu * Math.min(1.4, 0.35 + c.offRoad * 0.65) : mu * c.tyre;
}

/** Rolling drag builds from rest so even a light engine can pull away. */
export function looseResistance(massKg: number, drag: number, speedKmh: number, blocked = false): number {
  return drag * G * massKg * (blocked ? 1 : Math.min(1, Math.abs(speedKmh) / 15));
}

/** The most braking force the tyres can take before they lock, N (a bike's rear lifts first). */
export function brakeLimit(c: Chassis, mu: number, v: number): number {
  const grip = mu * (c.along ?? 1) * ALONG_BRAKE * (c.massKg * G + c.downforce * v * v);
  return c.bike ? Math.min(grip, (c.massKg * G * c.wheelbase * (1 - c.front)) / c.cgHeight) : grip;
}

/** The car's motion in its own frame, carried from frame to frame. */
export interface Motion {
  /** Sideways speed at the centre of mass, m/s (+ right). */
  vy: number;
  /** Yaw rate, rad/s (+ turning right). */
  r: number;
  /** Front wheels' steering angle, rad (+ right). */
  delta: number;
  /**
   * Out: the force the tyres are taking out of the car's speed, N. Cornering hard costs speed
   * (the front tyres' grip leans back against the motion), a slide much more, and so does the
   * stability control braking wheels to straighten the car.
   */
  scrub?: number;
  slipF?: number;
  slipR?: number;
  forceF?: number;
  forceR?: number;
  /** Out: stability control stepped in this step. */
  esc?: boolean;
}

export interface Controls {
  /** Forward speed, m/s (the engine simulation's). */
  vx: number;
  /** Driver's steering, -1 full left .. 1 full right. */
  steer: number;
  /** How hard the car is speeding up (+) or slowing (-), m/s²: weight moves with it, and it spends grip. */
  accel: number;
  /** Grip under the tyres (surface and tyres together): about 1 for a road car on dry tarmac. */
  mu: number;
  /** Driver aids in use (default: the car's own). */
  aids?: Aids;
  /** The brakes have locked the wheels: a sliding tyre barely steers. */
  locked?: boolean;
  /** The driven wheels are spinning, 0-1. */
  wheelspin?: number;
  /** The lane assist is steering: it can turn the wheel quicker than a smooth pair of hands. */
  assisted?: boolean;
  /** How far the ground leans across the car, rad (+: its right side lower): gravity pulls it that way. */
  bank?: number;
  /** Loose ground has a wider, gentler slip curve. */
  loose?: boolean;
  /** How much wider the slip curve is than dry tarmac, 1 for tarmac. */
  slip?: number;
  frontAxle?: Axle;
  rearAxle?: Axle;
}

/** How far the wheel can be turned at a speed: lots when parking, a little at speed (like a real rack's feel). */
export const steerLock = (vx: number) => Math.min(0.55, Math.max(0.055, 0.55 / (1 + Math.max(0, vx) / 6)));

/**
 * Each axle's tyres: cornering stiffness per unit of load (1/rad: how quickly force builds as
 * they slip) and the shape of the curve past its peak. A road car is set up to understeer:
 * the rears are stiffer and give up their grip gently (a sliding rear keeps ~90% of its peak),
 * so at the limit the nose runs wide before the tail steps out, and a slide comes back without
 * snapping the other way. The fronts keep ~80% once they slide.
 */
const FRONT = { stiffness: 20, shape: 1.42 };
const REAR = { stiffness: 30, shape: 1.25 };
const LOOSE_FRONT = { stiffness: 5.5, shape: 1.12 };
const LOOSE_REAR = { stiffness: 10, shape: 1.08 };
const slippedFront = { stiffness: LOOSE_FRONT.stiffness, shape: LOOSE_FRONT.shape };
const slippedRear = { stiffness: LOOSE_REAR.stiffness, shape: LOOSE_REAR.shape };
type Tyre = typeof FRONT;
/**
 * The steering a bend needs beyond its geometry, rad per m/s² of cornering: that's the
 * understeer the tyres give (for the lane assist, which steers to a line like a driver would).
 */
export const UNDERSTEER = (1 / FRONT.stiffness - 1 / REAR.stiffness) / G;
/** B·α at the peak of a tyre's curve: its best slip angle, in units of 1/B. */
const peakBA = (t: Tyre) => Math.tan(Math.PI / (2 * t.shape));

/**
 * A tyre's sideways force at a slip angle (the "magic formula"): it rises steeply, peaks at
 * a few degrees of slip, then falls away as the tyre slides. So there's a best slip angle,
 * and a car pushed past it slides with less grip than it had: understeer if it's the front,
 * a spin starting if it's the rear.
 */
export function tyreForce(alpha: number, load: number, peak: number, t: Tyre = FRONT): number {
  if (peak < 1) return 0;
  const B = (t.stiffness * load) / (t.shape * peak);
  return -peak * Math.sin(t.shape * Math.atan(B * alpha));
}

// Standalone handling callers have no suspension. Reuse scratch for that synchronous solve.
const estimatedFront = axle();
const estimatedRear = axle();

/**
 * One step of a dynamic bicycle model, on the real car's tyres and weight.
 *
 * Each axle's grip comes from the weight on it, and weight moves: forward on the brakes (the
 * nose bites, the tail goes light: lift off or brake into a bend and the car tightens its line),
 * back under power. Accelerating spends the driven wheels' grip, so a rear-drive car can be
 * powered sideways, and spinning wheels spend nearly all of it. Let go of the wheel and it
 * self-centres the way the front is travelling (caster), which is how a slide is caught.
 *
 * The aids are the car's own: stability control reins in a car rotating more than it's
 * steered (and costs some speed doing it); traction control eases the power as the rear slips.
 * Without them, as in an F40 or a '71 'Cuda, too much power or a lift mid-bend can spin it.
 *
 * Returns how hard the tyres are sliding, 0-1 (for smoke and sound).
 */
export function stepHandling(m: Motion, c: Chassis, u: Controls, dt: number): number {
  const vx = Math.max(0, u.vx);
  let frontTyre: Tyre = FRONT;
  let rearTyre: Tyre = REAR;
  if (u.loose) {
    const slip = Math.min(1.5, Math.max(0.85, u.slip ?? 1));
    if (slip === 1) {
      frontTyre = LOOSE_FRONT;
      rearTyre = LOOSE_REAR;
    } else {
      slippedFront.stiffness = LOOSE_FRONT.stiffness / slip;
      slippedFront.shape = LOOSE_FRONT.shape;
      slippedRear.stiffness = LOOSE_REAR.stiffness / slip;
      slippedRear.shape = LOOSE_REAR.shape;
      frontTyre = slippedFront;
      rearTyre = slippedRear;
    }
  }
  const aids = u.aids ?? c.aids;
  const L = c.wheelbase;
  const a = L * (1 - c.front); // centre of mass to front axle
  const b = L * c.front; // to rear axle
  const mass = c.massKg;
  const Iz = mass * a * b;
  const v0 = Math.max(vx, 0.5);

  // the wheel turns at a hand's pace (quicker back than out); let go and it self-centres along
  // the way the front wheels are travelling, which countersteers a slide by itself
  const lock = steerLock(vx);
  let target = u.steer * lock;
  // A rider steers for lean. Above walking pace, limit bar angle to the
  // curvature the tyres can support plus the slip needed to hold that lean.
  if (c.bike && !u.assisted && vx > 4) {
    const bars = u.mu * (0.026 + G * L / (vx * vx));
    target = Math.max(-bars, Math.min(bars, target));
  }
  const released = Math.abs(u.steer) < 0.015 && vx > 4;
  // (back to the middle in an ordinary bend; it only winds on opposite lock in a real slide, and
  // then most of the way, since one that follows the slide exactly overshoots as the tail comes back)
  if (released) {
    const sliding = Math.min(1, Math.max(0, (Math.abs(Math.atan2(m.vy, v0)) - 0.05) / 0.1));
    target = Math.max(-0.4, Math.min(0.4, Math.atan2(m.vy + a * m.r, v0) * 0.7 * sliding));
  }
  // Follow filtered input without imposing a second, slower ramp.
  const out = u.assisted ? Math.max(0.5, lock * 5) : Math.max(0.36, lock * 5);
  // (a free wheel spins round on its own, quicker than any hand)
  const rate = released ? 1.6 : Math.abs(target) < Math.abs(m.delta) || Math.sign(target) !== Math.sign(m.delta) ? out * 1.9 : out;
  m.delta += Math.max(-rate * dt, Math.min(rate * dt, target - m.delta));

  const measured = u.frontAxle && u.rearAxle;
  const front = measured ? u.frontAxle! : estimatedFront;
  const rear = measured ? u.rearAxle! : estimatedRear;
  if (!measured) {
    const weight = mass * G + c.downforce * vx * vx;
    const shift = mass * Math.max(-G, Math.min(1.2 * G, u.accel)) * c.cgHeight / L;
    front.load = Math.max(0.15 * mass * G * c.front, weight * c.front - shift);
    rear.load = Math.max(0.15 * mass * G * (1 - c.front), weight * (1 - c.front) + shift);
    front.driven = front.effective = front.load * lateralLoss(c, vx * m.r, front.load, c.rollFront);
    rear.driven = rear.effective = rear.load * lateralLoss(c, vx * m.r, rear.load, 1 - c.rollFront);
    capacities(front, c, u.mu, true);
    capacities(rear, c, u.mu, false, u.loose);
  }
  const fzF = front.load;
  const fzR = rear.load;
  const grip = u.mu * (c.bike ? 1.1 : 1);
  const drive = Math.max(0, u.accel) * mass;
  const brake = Math.max(0, -u.accel) * mass;
  const spin = u.wheelspin ?? 0;
  const braking = Math.min(1, brake / (mass * G * 0.6));
  // Bias the centre differential towards the rear, redistributing excess to the other axle.
  const rearShare = rear.drive / Math.max(1, front.drive + rear.drive);
  const driveR = c.rearDrive === 1 ? drive : Math.min(rear.drive,
    Math.max(drive - front.drive, drive * (rearShare + c.rearDrive) / 2));
  const brakeF = Math.min(1, front.brake / Math.max(1, front.brake + rear.brake) + 0.1);
  const pushF = (drive - driveR) / Math.max(1, front.drive) + brake * brakeF / Math.max(1, front.brake) + spin * (1 - c.rearDrive) * 0.6;
  const pushR = driveR / Math.max(1, rear.drive) + spin * c.rearDrive * 0.6;
  const stopR = brake * (1 - brakeF) / Math.max(1, rear.brake);
  const maxF = lateralPeak(front, pushF, 0.96) * (u.locked ? 0.3 : 1);
  const bankPull = G * Math.sin(Math.max(-0.6, Math.min(0.6, u.bank ?? 0)));

  let sliding = 0;
  let scrub = 0;
  m.esc = false;
  const steps = Math.max(1, Math.ceil(dt / (1 / 240)));
  const h = dt / steps;
  for (let i = 0; i < steps; i++) {
    const v = Math.max(vx, 0.5);
    // how hard it's cornering now: weight thrown onto the outer tyres, and the suspension's
    // roll steer taking a little lock off the front
    const ay = vx * m.r;
    const aF = m.slipF = relaxSlip(m.slipF ?? 0, Math.atan2(m.vy + a * m.r, v) - (m.delta - c.compliance * ay), vx, h);
    const aR = m.slipR = relaxSlip(m.slipR ?? 0, Math.atan2(m.vy - b * m.r, v), vx, h);
    const tcEase = aids.tc ? 1 - Math.min(1, Math.max(0, (Math.abs(aR) - 0.05) / 0.08)) : 1;
    const maxR = lateralPeak(rear, pushR * tcEase + stopR, aids.tc ? 0.8 : 0.94) * (u.locked ? 0.6 : 1);
    const fF = m.forceF = tyreForce(aF, fzF, maxF, frontTyre);
    const fR = m.forceR = tyreForce(aR, fzR, maxR, rearTyre);
    const cosD = Math.cos(m.delta);
    m.vy += ((fF * cosD + fR) / mass - vx * m.r + bankPull) * h;
    m.r += ((a * fF * cosD - b * fR) / Iz) * h;
    // the front tyres' force leans back against the motion when they're turned, and a car
    // travelling sideways turns its speed into the slide
    let lost = fF * Math.sin(m.delta) - mass * m.vy * m.r;
    // stability control (or, on a bike, the rider): it never fights a car that turns less than
    // asked (that's just grip running out), only one rotating more than the wheel asks, by
    // braking a wheel or two, which costs speed
    if ((aids.esc || c.bike) && vx > 4) {
      // (what the driver asks for: their hands on the wheel, not the wheel self-centring in a slide)
      const asked = Math.max(-grip * G / v, Math.min(grip * G / v, (vx * Math.tan(u.steer * lock)) / L));
      const over = Math.sign(m.r) !== Math.sign(asked) ? Math.abs(m.r - asked) : Math.abs(m.r) - Math.abs(asked);
      if (over > 0.04) {
        const k = Math.min(1, (over - 0.04) / 0.15);
        m.r += (asked - m.r) * Math.min(1, k * 3.5 * h);
        lost += k * mass * G * 0.25;
        if (!c.bike && k > 0.15) m.esc = true;
      }
    }
    // on the brakes (no aids needed) the car holds the line it's steered on rather than swapping
    // ends: a locked car skids straight on, and a hard stop mid-bend just runs a little wide
    if (braking > 0 && vx > 4) {
      const asked = u.locked ? 0 : Math.max(-grip * G / v, Math.min(grip * G / v, (vx * Math.tan(m.delta)) / L));
      m.r += (asked - m.r) * Math.min(1, braking * (u.locked ? 6 : 3) * h);
      m.vy *= 1 - Math.min(1, braking * 1.5 * h);
    }
    // The engine sets speed along the car: keep loose-ground slides catchable, and yaw within
    // what grip can turn. On tarmac a spin can carry more sideways speed.
    const maxVy = (u.loose ? vx * 0.55 : vx) + 0.3;
    if (Math.abs(m.vy) > maxVy) m.vy = Math.sign(m.vy) * maxVy;
    const rLimit = u.loose ? (grip * G * 1.15) / Math.max(v, 3) + 0.03 : (grip * G * 2.2) / Math.max(v, 3) + 0.6;
    const yawLimit = c.bike ? Math.min(rLimit, grip * G / Math.max(v, 3)) : rLimit;
    if (Math.abs(m.r) > yawLimit) m.r = Math.sign(m.r) * yawLimit;
    scrub += lost / steps;
    // how far the tyres are towards (or past) the slip angle where they grip best
    const peakF = (peakBA(frontTyre) * frontTyre.shape * Math.max(1, maxF)) / (frontTyre.stiffness * Math.max(1, fzF));
    const peakR = (peakBA(rearTyre) * rearTyre.shape * Math.max(1, maxR)) / (rearTyre.stiffness * Math.max(1, fzR));
    // (a front tyre pushed wide squeals more than it smokes; the rear sliding is what smokes)
    sliding = Math.max((Math.abs(aF) / (u.loose ? 0.14 : peakF)) * 0.6, Math.abs(aR) / (u.loose ? 0.16 : peakR));
  }
  // slow: plain geometry, and nothing to slide on
  const w = Math.min(1, Math.max(0, (vx - 1) / 3));
  if (w < 1) {
    const rKin = (vx * Math.tan(m.delta)) / L;
    m.r = rKin + (m.r - rKin) * w;
    m.vy *= w;
    scrub *= w;
  }
  m.scrub = Math.max(-0.3 * mass * G, Math.min(1.5 * mass * G, scrub));
  // (at walking pace and below nothing slides: a wheel turned on a parked car is just turned)
  return Math.min(1, Math.max(0, (sliding - 0.8) / 1.2)) * w;
}
