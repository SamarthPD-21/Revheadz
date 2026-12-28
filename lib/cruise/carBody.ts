import { available, axle, capacities, contactLoads } from "./axle";
import type { CarPose } from "./carPose";
import { gripUnder, groundUnder, type Ground, type GripConditions } from "./grip";
import type { Footing } from "./ground";
import { brakeLimit, stepHandling, tractionLimit, type Aids, type Chassis, type Controls as HandlingControls, type Motion } from "./handling";
import { bendsAhead, laneAssist, type Bend, type LaneCar } from "./laneAssist";
import { KEEP_BEHIND, Progress, WrongWay } from "./progress";
import { railCheck, railResult, type RailCar, type RailResult, type RailSides } from "./railContact";
import { LANE_OFFSET, ROAD_VERSION, rightOf, roadHalfAt, type RoadPoint } from "./road";
import { contact, road as roadMaterial, type Contact, type SurfaceMaterial } from "./surfaceContact";
import { RoadFeedback, RUMBLE_SPACING } from "./roadFeel";
import { stepStance, wheelContacts, type Stance, type StanceCar, type WheelContacts, type WheelSpot } from "./stance";
import { createSuspension, resetSuspension, stepSpring } from "./suspension";
import type { Landscape } from "./terrain";
import { bridgeAt } from "./verge";

/** Where the car is in its world: enough to come back to exactly the same place. */
export interface Place {
  roadVersion?: number;
  x: number;
  z: number;
  yaw: number;
  s: number;
  lane: number;
  /** The furthest along the road reached (the world behind it is closed). */
  reached?: number;
}

/** What to warn the driver about: heading back down the road, or nearing where it's closed. */
export type RoadWarning = "wrong-way" | "closed" | null;

/** A knock: the share of its speed the car keeps, and how hard it was (m/s). */
export interface Impact {
  share: number;
  strength: number;
}

/** What the driver and the engine are doing that moves the car (see the scene's Drive). */
export interface Controls {
  /** How fast it's going, below 0 when it rolls against the gear it's in. */
  speedKmh: number;
  reverse?: boolean;
  steer: number;
  locked: boolean;
  /** The parking brake holds the rear wheels only; the brake pedal, 0-1, all of them. */
  handbrake?: boolean;
  brake?: number;
  wheelspin: number;
  shiftImpulse?: number;
}

/** m. */
export interface CarSize {
  readonly length: number;
  readonly width: number;
}

export interface BodyProbe {
  at(x: number, z: number, out: Footing): Footing;
}

const blankFooting = (): Footing => ({ y: 0, road: false, s: 0, d: 0, dry: 0, depth: 0 });
const looked = blankFooting();
const point: RoadPoint = { x: 0, y: 0, z: 0, heading: 0, curvature: 0, grade: 0 };
/** The car as handed to the rail check and to the lane assist, filled in afresh each step. */
const railCar: RailCar = { x: 0, z: 0, yaw: 0, width: 0, length: 0, bike: false };
const laneCar: { -readonly [K in keyof LaneCar]: LaneCar[K] } = { x: 0, z: 0, yaw: 0, r: 0, s: 0, time: 0, lane: 0, lastSteerAt: 0 };

/** The car as handed to the stance, filled in afresh each step. */
const stanceCar: StanceCar = { x: 0, z: 0, yaw: 0, speed: 0, r: 0, spots: [], footing: looked, chassis: { bike: false, wheelbase: 1, track: 1 } };

const damp = (current: number, target: number, rate: number, dt: number) => current + (target - current) * (1 - Math.exp(-rate * dt));
/** The one of `spots` closest to where `spot` is, or -1 if there are none. */
function nearestSpot(spots: readonly WheelSpot[], spot: WheelSpot): number {
  let best = -1, least = Infinity;
  for (let i = 0; i < spots.length; i++) {
    const away = Math.hypot(spots[i].x - spot.x, spots[i].z - spot.z);
    if (away < least) {
      least = away;
      best = i;
    }
  }
  return best;
}
/** An angle brought into -π..π (for turning the short way round). */
const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * The car as it travels: where it is, which way it points, how it's moving, how it stands on the
 * ground and how far along the road it has got. It is held to the rails, the closed road and the
 * water's edge here. `step` drives it on by a moment and needs no renderer; what draws it asks
 * for a pose (`writePose`) and works from that.
 */
export class CarBody implements Stance {
  /** Where it is, m, and which way it points, rad. */
  x = 0;
  z = 0;
  yaw = 0;
  private readonly surfaceState = {
    airborne: false, offRoad: false, depth: 0, blocked: false, slide: 0,
    drag: 0, slip: 1, loose: 0, name: "Tarmac", material: roadMaterial as SurfaceMaterial,
    gain: 0, hz: 520, attack: 0.12,
  };
  private readonly centerContact: Contact = contact();
  private readonly surfaceGround: Ground = { name: "", mu: 0, loose: false };
  private surfaceReady = false;
  private surfaceGripFactor = 1;
  private surfaceDrag = 0;
  private surfaceSlip = 1;
  private surfaceLoose = 0;
  private surfaceGain = 0;
  private surfaceHz = 520;
  private surfaceAttack = 0.12;
  private surfaceMaterial: SurfaceMaterial = roadMaterial;
  private surfaceName = "Tarmac";
  private frontGripFactor = 1;
  private rearGripFactor = 1;
  private frontLoose = 0;
  private rearLoose = 0;
  private readonly frontAxle = axle();
  private readonly rearAxle = axle();
  private readonly handling: HandlingControls = { vx: 0, steer: 0, accel: 0, mu: 1 };
  /** How it's moving in its own frame. */
  readonly motion: Motion = { vy: 0, r: 0, delta: 0 };
  /** Distance along the road of the nearest road point (where the world is laid out from), m. */
  s = 0;
  /** What's under the middle of the car; null until it has been looked at. */
  footing: Footing | null = null;
  private readonly underCar = blankFooting();

  /** How it stands on the ground (see Stance). Its sideways slip is `motion.vy`; this `vy` is up. */
  y = 0;
  vy = 0;
  airborne = false;
  tiltP = 0;
  tiltR = 0;
  pitch = 0;
  pitchVel = 0;
  roll = 0;
  private poseScale = 1;
  private readonly roughRide = { value: 0, velocity: 0 };
  readonly heave = { value: 0, velocity: 0 };
  readonly bumpPitch = { value: 0, velocity: 0 };
  readonly bumpRoll = { value: 0, velocity: 0 };
  /** Where its wheels stand, and the ground under each. */
  wheelSpots: readonly WheelSpot[] = [];
  contacts: WheelContacts = wheelContacts(0);
  /** The sprung body on its springs; reset whenever the car is put somewhere new. */
  readonly suspension = createSuspension(0);
  /** How far each wheel hangs below its rest, m, and how far it has turned (see CarPose). */
  private wheels: CarPose["wheels"] = [];
  private formula = false;

  /** Its speed at the last step, m/s, never negative, and how fast that's rising, smoothed, m/s². */
  prevV = 0;
  accelSm = 0;
  /** The road's surface, joints and rumble strips as they come through the wheels. */
  readonly roadFeedback = new RoadFeedback();
  private readonly hills = (x: number, z: number) => this.land.hills(x, z);
  private readonly support = (x: number, z: number) => this.land.supportHeight(x, z);

  /** The weather and season it's in. Each step sets it, and the grip read out follows it. */
  conditions: Readonly<GripConditions> = { wet: 0, lightWet: 0, winter: false, snowCover: 0 };
  /** Driver aids in use; null: the car's own. */
  aids: Aids | null = null;
  /** Seconds driven so far. */
  private time = 0;

  /** Where across the road the lane assist steers for (+ right of the centre line). */
  lane = LANE_OFFSET;
  /** When the driver last steered against the lane assist, on the clock of `time`. */
  lastSteerAt = -10;
  /** The autopilot is steering (along its lane); otherwise the driver steers, wherever they like. */
  private autoSteer = false;
  private autopilotSetting?: boolean;
  private autopilotRunning?: boolean;
  private readonly bends: Bend[] = [];

  /** After glancing off a rail: the heading the car is easing round to, and for how long more. */
  private glance: { yaw: number; t: number } | null = null;
  /** The car's offset across the road last step (to tell which way it crossed a rail line). */
  private lastD = NaN;
  private readonly rail = railResult();
  private readonly railPosition: [number, number] = [0, 0];
  private impact: Impact | null = null;
  /** A knock's jolt through the camera, 0-1 (the camera lets it die away). */
  jolt = 0;

  /** How hard the tyres are sliding, 0-1. */
  slide = 0;
  /** How hard the driven wheels are spinning, 0-1 (from the simulation). */
  spin = 0;
  /** Stopped at the edge of deep water. */
  blocked = false;
  private readonly underTyres: Ground = { name: "Tarmac", mu: 1, loose: false };

  /** How far along the road the car has got: the world behind that is closed. */
  progress: Progress;
  private readonly wrongWay = new WrongWay();
  /** What the driver should be told about which way they're going. */
  warning: RoadWarning = null;
  /** Total distance driven, m. */
  distance = 0;

  /** Sets off from `start` metres along the road. `size` is read each step: the car's model will do. */
  constructor(
    private readonly land: Pick<Landscape, "road" | "hills" | "supportHeight">,
    private readonly probe: BodyProbe,
    private readonly barriers: RailSides,
    public chassis: Chassis,
    public size: CarSize,
    start: number,
  ) {
    this.putOnRoad(start, LANE_OFFSET);
    this.progress = new Progress(land.road, start);
  }

  /**
   * Fits the car's wheels: where each stands (see `wheelSpots` in stance), and whether they are a
   * formula car's. Each carries on from the wheel that was nearest there, so swapping the car's
   * model for another doesn't make them jump.
   */
  fitWheels(spots: readonly WheelSpot[], formula = false, keepPose = false): void {
    this.wheels = spots.map((spot) => {
      const was = nearestSpot(this.wheelSpots, spot);
      if (was < 0) return { drop: 0, turned: 0, compression: 0, load: 0 };
      const { drop, turned } = this.wheels[was];
      return { drop, turned, compression: 0, load: 0 };
    });
    this.formula = formula;
    this.wheelSpots = spots;
    if (!keepPose) return this.resetSuspension();
    this.contacts = wheelContacts(spots.length);
    resetSuspension(this.suspension, spots.length);
  }

  /** Clears the springs, their pose and the contact loads when the car is teleported, changed or reset. */
  resetSuspension(): void {
    resetSuspension(this.suspension, this.wheelSpots.length);
    this.surfaceReady = false;
    this.motion.slipF = this.motion.slipR = this.motion.forceF = this.motion.forceR = 0;
    this.contacts = wheelContacts(this.wheelSpots.length);
    for (const wheel of this.wheels) {
      wheel.drop = 0;
      wheel.compression = 0;
      wheel.load = 0;
    }
    this.pitch = 0;
    this.pitchVel = 0;
    this.roll = 0;
    this.airborne = false;
    this.vy = 0;
    this.poseScale = 1;
    this.roughRide.value = this.roughRide.velocity = 0;
    this.heave.value = 0;
    this.heave.velocity = 0;
    this.bumpPitch.value = 0;
    this.bumpPitch.velocity = 0;
    this.bumpRoll.value = 0;
    this.bumpRoll.velocity = 0;
  }

  /** Where the car is now (to save, and come back to with `restore`). */
  get placeNow(): Place {
    return { roadVersion: ROAD_VERSION, x: this.x, z: this.z, yaw: this.yaw, s: this.s, lane: this.lane, reached: this.progress.reached };
  }

  /** Puts the car back where it was. This starts a new `progress`. */
  restore(p: Place): void {
    this.lastD = NaN;
    this.s = p.s;
    if (p.roadVersion !== ROAD_VERSION) {
      const half = roadHalfAt(p.s) - 0.7;
      this.putOnRoad(p.s, Math.max(-half, Math.min(half, p.lane)));
    } else {
      this.x = p.x;
      this.z = p.z;
      this.yaw = p.yaw;
      this.lane = p.lane;
    }
    this.land.road.ensure(p.s + 2000);
    // the world stays closed as far as it had been (never ahead of where the car is)
    this.progress = new Progress(this.land.road, Math.max(p.s, Math.min(p.reached ?? p.s, p.s + KEEP_BEHIND)));
    Object.assign(this.motion, { vy: 0, r: 0, delta: 0 });
    this.resetSuspension();
  }

  /** Puts the car on the road at arc length s, `lane` metres right of the centre, facing along it. */
  putOnRoad(s: number, lane: number): void {
    const p = this.land.road.at(s, point);
    const [rx, rz] = rightOf(p.heading);
    this.s = s;
    this.lane = lane;
    this.x = p.x + rx * lane;
    this.z = p.z + rz * lane;
    this.yaw = p.heading;
    Object.assign(this.motion, { vy: 0, r: 0, delta: 0 });
    this.footing = null;
    this.resetSuspension();
  }

  /** Back to the nearest bit of road, in the right-hand lane, pointing the way the road goes. */
  resetToRoad(): void {
    this.lastD = NaN;
    const f = this.probe.at(this.x, this.z, looked);
    // (never into the closed part of the road behind)
    this.putOnRoad(Math.max(this.progress.boundary + 60, Number.isFinite(f.s) ? f.s : this.s), LANE_OFFSET);
  }

  /** Looks at what's under the car now, and how far along the road that is. */
  findFooting(): Footing {
    const f = this.probe.at(this.x, this.z, this.underCar);
    this.footing = f;
    if (Number.isFinite(f.s)) this.s = f.s;
    return f;
  }

  /** Off across country, well clear of the road. */
  get offRoad(): boolean {
    const f = this.footing;
    return !f || !Number.isFinite(f.d) || Math.abs(f.d) > roadHalfAt(this.s) + 8;
  }

  /**
   * Follows the autopilot's setting and whether the engine runs. Returns whether the car had to be
   * put back on the road.
   */
  syncAutoSteer(setting: boolean, running: boolean): boolean {
    const changed = setting !== this.autopilotSetting;
    const ignitionChanged = running !== this.autopilotRunning;
    this.autopilotSetting = setting;
    this.autopilotRunning = running;
    return (changed || (setting && ignitionChanged)) && this.setAutoSteer(setting && running);
  }

  /**
   * The autopilot takes the wheel (on) or hands it back. Taking it, it carries on in the lane the
   * car is in; if the car is out in the fields it's put back on the road first. Returns whether it was.
   */
  setAutoSteer(on: boolean): boolean {
    if (on === this.autoSteer) return false;
    this.autoSteer = on;
    if (!on) return false;
    const f = this.probe.at(this.x, this.z, looked);
    if (!Number.isFinite(f.d) || Math.abs(f.d) > roadHalfAt(this.s) + 8) {
      this.resetToRoad();
      return true;
    }
    this.lane = Math.max(-roadHalfAt(this.s) + 1, Math.min(roadHalfAt(this.s) - 1, f.d));
    return false;
  }

  /** The road ahead, for a driver (or the autopilot) choosing a speed: tightest bend within `ahead` m. */
  bendAhead(ahead: number): Bend[] {
    return bendsAhead(this.land.road, this.s, this.lane, ahead, this.offRoad, this.bends);
  }

  /** What's under the tyres. Reused: each call writes over the last one's. */
  private ground(): Readonly<Ground> {
    this.centerContact.x = this.x;
    this.centerContact.z = this.z;
    const g = groundUnder(this.footing, this.chassis, this.x, this.z, this.conditions, this.underTyres, this.centerContact);
    this.centerContact.name = g.name;
    this.centerContact.mu = g.mu;
    this.centerContact.loose = g.loose;
    return g;
  }

  /** Classifies each wheel's ground and totals its grip, drag, slip and load for this step. */
  private refreshSurfaces(): void {
    const list = this.contacts.surfaces;
    const spots = this.wheelSpots;
    if (!list || !list.length || !spots.length || list.length < spots.length) {
      this.surfaceReady = false;
      return;
    }
    const loads = this.contacts.load;
    const airborne = this.airborne;
    let weight = 0, grip = 0, drag = 0, slip = 0, loose = 0, gain = 0, hz = 0, attack = 0;
    let frontW = 0, frontGrip = 0, frontL = 0, rearW = 0, rearGrip = 0, rearL = 0;
    let heaviest = -1, dominant = list[0].material;
    const c = this.chassis;
    for (let i = 0; i < spots.length; i++) {
      const sample = list[i];
      const f = sample.footing;
      const g = groundUnder(f, c, sample.x, sample.z, this.conditions, this.surfaceGround, sample);
      sample.name = g.name;
      sample.mu = g.mu;
      sample.loose = g.loose;
      const gv = gripUnder(g, f, c, sample.x, sample.z, this.conditions, airborne, this.roughRide.velocity, this.prevV);
      const w = Math.max(0, loads[i]);
      weight += w;
      grip += gv * w;
      drag += sample.drag * w;
      slip += sample.slip * w;
      gain += sample.gain * w;
      hz += sample.hz * w;
      attack += sample.attack * w;
      if (g.loose) loose += w;
      if (spots[i].front) {
        frontW += w;
        frontGrip += gv * w;
        if (g.loose) frontL += w;
      } else {
        rearW += w;
        rearGrip += gv * w;
        if (g.loose) rearL += w;
      }
      if (w > heaviest) {
        heaviest = w;
        dominant = sample.material;
        this.surfaceName = g.name;
      }
    }
    if (!weight) {
      this.surfaceReady = false;
      return;
    }
    this.surfaceReady = true;
    this.surfaceGripFactor = grip / weight;
    this.surfaceDrag = drag / weight;
    this.surfaceSlip = slip / weight;
    this.surfaceLoose = loose / weight;
    this.surfaceGain = gain / weight;
    this.surfaceHz = hz / weight;
    this.surfaceAttack = attack / weight;
    this.surfaceMaterial = dominant;
    this.frontGripFactor = frontW > 0 ? frontGrip / frontW : this.surfaceGripFactor;
    this.rearGripFactor = rearW > 0 ? rearGrip / rearW : this.surfaceGripFactor;
    this.frontLoose = frontW > 0 ? frontL / frontW : 0;
    this.rearLoose = rearW > 0 ? rearL / rearW : 0;
  }

  /** Grip under this car's tyres: the surface's, times what its tyres make of it. */
  private grip(): number {
    this.refreshSurfaces();
    if (this.surfaceReady) return this.surfaceGripFactor;
    return gripUnder(this.ground(), this.footing, this.chassis, this.x, this.z, this.conditions, this.airborne, this.roughRide.velocity, this.prevV);
  }

  private readonly gripReading = { name: "", factor: 0 };

  /** Reused until the next grip reading. */
  get gripInfo(): { name: string; factor: number } {
    this.gripReading.factor = this.grip();
    this.gripReading.name = this.surfaceReady ? this.surfaceName : this.ground().name;
    return this.gripReading;
  }

  /** How hard it's being pushed sideways through a bend, m/s². */
  get lateralAccel(): number {
    return this.prevV * this.motion.r;
  }

  /** The slope along the car (rise per metre), for gravity in the simulation. */
  get grade(): number {
    return this.airborne ? 0 : Math.tan(this.tiltP);
  }

  private prepareAxles(mu: number): boolean {
    if (!this.suspension.ready || !this.wheelSpots.length) return false;
    const c = this.chassis;
    contactLoads(this.frontAxle, this.rearAxle, c, this.wheelSpots, this.contacts.load, this.prevV);
    const front = this.surfaceReady ? this.frontGripFactor : mu;
    const rear = this.surfaceReady ? this.rearGripFactor : mu;
    capacities(this.frontAxle, c, front, true);
    capacities(this.rearAxle, c, rear, false, this.surfaceReady ? this.rearLoose > 0.5 : this.underTyres.loose);
    return true;
  }

  get traction(): number {
    const c = this.chassis;
    const mu = this.grip();
    if (!this.prepareAxles(mu)) return tractionLimit(c, mu, this.accelSm, this.grade, this.prevV, this.lateralAccel);
    const priority = (this.aids ?? c.aids).tc ? 0.96 : 0.75;
    const rear = this.rearAxle.drive * available(this.rearAxle, this.motion.forceR ?? 0, priority);
    if (c.bike) return Math.min(rear, c.massKg * 9.81 * c.wheelbase * c.front / c.cgHeight);
    return c.rearDrive === 1 ? rear : rear + this.frontAxle.drive * available(this.frontAxle, this.motion.forceF ?? 0, priority);
  }

  get brakeGrip(): number {
    const c = this.chassis;
    const mu = this.grip();
    if (!this.prepareAxles(mu)) return brakeLimit(c, mu, this.prevV);
    const force = this.frontAxle.brake * available(this.frontAxle, this.motion.forceF ?? 0, 0.8)
      + this.rearAxle.brake * available(this.rearAxle, this.motion.forceR ?? 0, 0.8);
    return c.bike ? Math.min(force, c.massKg * 9.81 * c.wheelbase * (1 - c.front) / c.cgHeight) : force;
  }

  /** The force the tyres are taking out of the car's speed through bends and slides, N. */
  get scrub(): number {
    if (this.airborne) return 0;
    return this.motion.scrub ?? 0;
  }

  /** Stability control is braking a wheel to keep the car in line. */
  get escActive(): boolean {
    return Boolean(this.motion.esc);
  }

  /** Underfoot in free roam: what slows the car (grass, dirt, water) and whether it's run into deep water. */
  get surface(): {
    airborne: boolean; offRoad: boolean; depth: number; blocked: boolean; slide: number;
    drag: number; slip: number; loose: number; name: string; material: SurfaceMaterial;
    gain: number; hz: number; attack: number;
  } {
    const f = this.footing;
    const surface = this.surfaceState;
    this.refreshSurfaces();
    surface.airborne = this.airborne;
    surface.offRoad = !!f && !f.road;
    surface.depth = f ? f.depth : 0;
    surface.blocked = this.blocked;
    surface.slide = this.slide;
    if (this.surfaceReady) {
      surface.drag = this.airborne ? 0 : this.surfaceDrag;
      surface.slip = this.surfaceSlip;
      surface.loose = this.surfaceLoose;
      surface.name = this.surfaceName;
      surface.material = this.surfaceMaterial;
      surface.gain = this.surfaceGain;
      surface.hz = this.surfaceHz;
      surface.attack = this.surfaceAttack;
    } else {
      const g = this.ground();
      surface.drag = this.airborne ? 0 : this.centerContact.drag;
      surface.slip = this.centerContact.slip;
      surface.loose = this.centerContact.loose ? 1 : 0;
      surface.name = g.name;
      surface.material = this.centerContact.material;
      surface.gain = this.centerContact.gain;
      surface.hz = this.centerContact.hz;
      surface.attack = this.centerContact.attack;
    }
    if (this.airborne) surface.gain = 0;
    return surface;
  }

  /** The ground or the road's edge is shaking the car enough to feel through a controller. */
  get rumbleSurface(): boolean {
    return (!!this.footing && !this.footing.road) || Math.abs(this.heave.velocity) > 0.65 || this.roadFeedback.rumble > 0.1 || this.roadFeedback.joint > 0;
  }

  get journeyOnRoad(): boolean { return !!this.footing?.road && !this.blocked && !this.airborne; }
  get journeySmooth(): boolean { return this.journeyOnRoad && this.slide < 0.2; }

  /** How far the road's joints and rumble strips lift the whole car above `y`, m. */
  get roadShake(): number {
    return this.roadFeedback.bump + this.roadFeedback.rumble * 0.002 * Math.sin(this.s * Math.PI * 2 / RUMBLE_SPACING);
  }

  /** The last knock since asked. */
  takeImpact(): Impact | null {
    const hit = this.impact;
    this.impact = null;
    return hit;
  }

  /** Takes a knock, on top of any not yet asked for: the least speed kept and the hardest of them count. */
  knock(share: number, strength: number): void {
    this.impact = { share: Math.min(this.impact?.share ?? 1, share), strength: Math.max(this.impact?.strength ?? 0, strength) };
  }

  /**
   * Drives the car on by `dt`: moves it, takes up the change of speed, stands it on the ground
   * there and feels the road under it. `followProgress` is left to the caller, once whatever
   * draws the road has caught up: the road behind closes only then. Returns what came of running
   * into a rail (reused: the next step writes over it), or null.
   */
  step(dt: number, drive: Readonly<Controls>, conditions: Readonly<GripConditions>): Readonly<RailResult> | null {
    this.time += dt;
    this.conditions = conditions;
    const signedV = drive.speedKmh / 3.6;
    const rail = this.move(drive, signedV, dt);
    const v = Math.abs(signedV);
    const accel = dt > 0 ? (v - this.prevV) / dt : 0;
    this.accelSm = damp(this.accelSm, accel, 3, dt);
    this.prevV = v;
    const longAccel = accel * (drive.reverse ? -1 : 1);
    this.stand(dt, longAccel, drive.shiftImpulse ?? 0);
    this.turnWheels(drive, dt);
    this.feelRoad(dt, drive.speedKmh);
    return rail;
  }

  /** Writes how the car stands now into `out`, which must have as many wheels as the car. */
  writePose(out: CarPose): void {
    out.x = this.x;
    out.y = this.y + this.roadShake;
    out.z = this.z;
    out.yaw = this.yaw;
    out.tiltP = this.tiltP;
    out.tiltR = this.tiltR;
    out.roll = this.chassis.bike ? this.roll : this.roll * this.poseScale;
    out.pitch = this.pitch * this.poseScale;
    out.heave = this.heave.value * this.poseScale;
    out.bumpPitch = this.bumpPitch.value;
    out.bumpRoll = this.bumpRoll.value;
    out.steer = this.motion.delta;
    for (let i = 0; i < out.wheels.length; i++) {
      out.wheels[i].drop = this.wheels[i].drop;
      out.wheels[i].turned = this.wheels[i].turned;
      out.wheels[i].compression = this.wheels[i].compression;
      out.wheels[i].load = this.wheels[i].load;
    }
  }

  /** Stands the car on whatever is under its wheels (see stance); a `dt` of 0 puts it straight down. */
  stand(dt: number, accel = 0, shiftImpulse = 0): void {
    stanceCar.footing = this.findFooting();
    stanceCar.x = this.x;
    stanceCar.z = this.z;
    stanceCar.yaw = this.yaw;
    stanceCar.speed = this.prevV;
    stanceCar.r = this.motion.r;
    stanceCar.chassis = this.chassis;
    stanceCar.spots = this.wheelSpots;
    stanceCar.formula = this.formula;
    stanceCar.accel = accel;
    stanceCar.shiftImpulse = shiftImpulse;
    const landing = stepStance(this, this.contacts, stanceCar, this.probe, dt);
    this.jolt = Math.max(this.jolt, landing.jolt);
    if (landing.strength > 0) this.knock(landing.share, landing.strength);
    // Grip responds to surface roughness alone. Dive and roll already affect axle loads.
    let rough = 0;
    for (let i = 0; i < this.contacts.rough.length; i++) rough += this.contacts.rough[i];
    stepSpring(this.roughRide, rough / Math.max(1, this.contacts.rough.length), dt, 0.075);
    this.dropWheels();
  }

  /** Places each wheel from its contact compression and the body's heave, pitch and roll. */
  private dropWheels(): void {
    const susp = this.suspension;
    const cfg = susp.config;
    const cgX = cfg?.cgX ?? 0;
    const cgZ = cfg?.cgZ ?? 0;
    const tiltP = this.tiltP;
    const tiltR = this.tiltR;
    const travel = cfg?.corners[0]?.travel ?? 0.095;
    // A sharp terrain seam can exceed the entire suspension stroke. Keep the
    // rendered body and hubs together without feeding a pose limit into physics.
    let excursion = Math.abs(susp.height);
    for (let i = 0; i < this.wheelSpots.length; i++) {
      const spot = this.wheelSpots[i];
      excursion = Math.max(excursion, Math.abs(susp.height + spot.x * susp.pitch - spot.z * susp.roll));
    }
    this.poseScale = excursion > travel ? travel / excursion : 1;
    const pitch = tiltP + susp.pitch * this.poseScale;
    const roll = tiltR + susp.roll * this.poseScale;
    const sinP = Math.sin(pitch);
    const cosP = Math.cos(pitch);
    const sinR = Math.sin(roll) * cosP;
    const sinP0 = Math.sin(tiltP);
    const sinR0 = Math.sin(tiltR) * Math.cos(tiltP);
    for (let i = 0; i < this.wheels.length; i++) {
      const spot = this.wheelSpots[i];
      const wheel = this.wheels[i];
      const compression = this.contacts.compression[i];
      const armX = spot.x - cgX;
      const armZ = spot.z - cgZ;
      const bodyOffset = susp.height * this.poseScale + armX * (sinP - sinP0) - armZ * (sinR - sinR0);
      const floor = this.contacts.height[i] - this.y - spot.x * sinP0 + spot.z * sinR0;
      const target = Math.max(floor, bodyOffset + compression);
      wheel.drop = Math.max(-travel, Math.min(travel, target));
      wheel.compression = compression;
      wheel.load = this.contacts.load[i];
    }
  }

  /** Turns each wheel by the road it covers: further when it's spinning, not at all when it's locked. */
  private turnWheels(drive: Readonly<Controls>, dt: number): void {
    const way = (drive.reverse ? -1 : 1) * (drive.speedKmh < 0 ? -1 : 1);
    for (let i = 0; i < this.wheels.length; i++) {
      const { front, r } = this.wheelSpots[i];
      if (drive.locked && (!drive.handbrake || !front || (drive.brake ?? 0) > 0)) continue;
      const driven = front ? this.chassis.rearDrive < 1 : this.chassis.rearDrive > 0;
      this.wheels[i].turned += (this.prevV + (driven ? drive.wheelspin * 12 : 0)) * dt * way / r;
    }
  }

  /** Takes in the road's surface, joints and rumble strips where the car is now. */
  private feelRoad(dt: number, speedKmh: number): void {
    const p = this.land.road.at(this.s, point);
    this.roadFeedback.step(this.s, bridgeAt(p, this.hills, this.support), p.halfWidth ?? roadHalfAt(this.s), p.curvature, this.footing?.d ?? this.lane, this.size.width, speedKmh, !!this.footing?.road && !this.airborne, dt);
  }

  /**
   * Moves the car: the tyre model turns steering into yaw and sideways slip, and the car goes
   * the way it's actually travelling, at `v` m/s. On autopilot it steers itself along its lane.
   */
  private move(drive: Readonly<Controls>, v: number, dt: number): Readonly<RailResult> | null {
    this.spin = drive.wheelspin;
    const direction = drive.reverse ? -1 : 1;
    const travelDirection = direction * (v < 0 ? -1 : 1);
    const assisted = this.autoSteer && !drive.reverse;
    const steer = assisted ? this.laneAssist(drive.steer, v, dt) : drive.steer;
    const u = this.handling;
    u.vx = Math.abs(v);
    u.steer = steer;
    u.accel = this.accelSm;
    u.mu = this.grip();
    u.aids = this.aids ?? undefined;
    u.locked = drive.locked;
    u.wheelspin = drive.wheelspin;
    u.assisted = assisted;
    u.bank = this.tiltR * travelDirection;
    u.loose = this.surfaceReady ? this.surfaceLoose > 0.35 : this.underTyres.loose;
    u.slip = this.surfaceReady ? this.surfaceSlip : 1;
    const measured = this.prepareAxles(u.mu);
    u.frontAxle = measured ? this.frontAxle : undefined;
    u.rearAxle = measured ? this.rearAxle : undefined;
    this.slide = stepHandling(this.motion, this.chassis, u, dt);
    this.yaw += this.motion.r * travelDirection * dt;
    // off a rail, the nose eases round to run along it rather than snapping
    if (this.glance) {
      this.yaw += wrapAngle(this.glance.yaw - this.yaw) * (1 - Math.exp(-9 * dt));
      this.glance.t -= dt;
      if (this.glance.t <= 0) this.glance = null;
    }
    const c = Math.cos(this.yaw);
    const sn = Math.sin(this.yaw);
    const vy = this.motion.vy * (v < 0 ? -1 : 1);
    let nx = this.x + (c * v * direction - sn * vy * direction) * dt;
    let nz = this.z + (sn * v * direction + c * vy * direction) * dt;
    // the guardrails: run into one and it stops you there
    const kept = this.railCheck(nx, nz, c * v * direction - sn * vy * direction, sn * v * direction + c * vy * direction, Math.abs(v));
    if (kept) [nx, nz] = kept;
    // the closed road behind: you're held short of it (by road still ahead, you never are)
    const p = this.progress;
    const was = p.ahead(this.x, this.z);
    const next = p.ahead(nx, nz);
    if (next < 25 && next < was) {
      const near = this.probe.at(nx, nz, looked);
      if (!(Number.isFinite(near.s) && Math.abs(near.d) < 200 && near.s >= p.boundary + 25)) {
        // slowed hard and held there (no wall to hit, so no bang)
        nx = this.x;
        nz = this.z;
        this.motion.vy *= 0.5;
        this.impact = { share: Math.min(this.impact?.share ?? 1, 0.6), strength: 0 };
      }
    }
    // deep water stops you at the edge; shallows you can splash through
    const ahead = this.probe.at(nx + c * this.size.length * 0.5, nz + sn * this.size.length * 0.5, looked);
    this.blocked = ahead.depth > 1.1;
    if (!this.blocked) {
      this.x = nx;
      this.z = nz;
    } else this.motion.vy = 0;
    // too steep across: the car slides down the hill sideways
    const over = Math.abs(this.tiltR) - 0.5;
    if (over > 0 && !this.chassis.bike && !kept) {
      const down = -Math.sign(this.tiltR);
      this.x += -sn * down * over * 9 * dt;
      this.z += c * down * over * 9 * dt;
    }
    return kept && this.rail.struck ? this.rail : null;
  }

  /**
   * Holds this step to the guardrails (see railContact) and takes on what came of it: the car is
   * turned to glance off, the picture jolts, and the knock is kept for the engine.
   * Returns where the car ends up, or null if it touched nothing.
   */
  private railCheck(nx: number, nz: number, wx: number, wz: number, v: number): [number, number] | null {
    railCar.x = this.x;
    railCar.z = this.z;
    railCar.yaw = this.yaw;
    railCar.width = this.size.width;
    railCar.length = this.size.length;
    railCar.bike = this.chassis.bike;
    const rail = this.rail;
    const hit = railCheck(rail, railCar, this.probe, this.land.road, this.barriers, nx, nz, wx, wz, v);
    this.lastD = rail.lastD;
    if (!hit) return null;
    if (rail.struck) {
      if (rail.glance) this.glance = { yaw: rail.glanceYaw, t: 0.35 };
      this.motion.vy *= 0.4;
      this.motion.r *= 0.4;
      this.knock(rail.share, rail.strength);
      this.jolt = Math.max(this.jolt, rail.jolt);
    }
    this.railPosition[0] = rail.x;
    this.railPosition[1] = rail.z;
    return this.railPosition;
  }

  /** The steering that keeps the car in its lane, from the driver's input (see laneAssist). */
  private laneAssist(input: number, v: number, dt: number): number {
    laneCar.x = this.x;
    laneCar.z = this.z;
    laneCar.yaw = this.yaw;
    laneCar.r = this.motion.r;
    laneCar.s = this.s;
    laneCar.time = this.time;
    laneCar.lane = this.lane;
    laneCar.lastSteerAt = this.lastSteerAt;
    const steer = laneAssist(laneCar, this.land.road, this.chassis, this.size.width, input, v, dt);
    this.lane = laneCar.lane;
    this.lastSteerAt = laneCar.lastSteerAt;
    return steer;
  }

  /**
   * Carries the closed line forward as the car gets further than ever along the road, works out
   * whether to warn the driver (heading back down the road, or nearing the closed road).
   */
  followProgress(dt: number, v: number, direction: number): void {
    const f = this.footing;
    const p = this.progress;
    if (f && Number.isFinite(f.s) && Math.abs(f.d) < 60) p.advance(f.s);
    // which way the car is actually travelling, against the road's own direction here
    const c = Math.cos(this.yaw);
    const sn = Math.sin(this.yaw);
    const tx = (c * v - sn * this.motion.vy) * direction;
    const tz = (sn * v + c * this.motion.vy) * direction;
    const speed = Math.hypot(tx, tz);
    let wrong = false;
    let closing: boolean;
    if (f && Number.isFinite(f.s) && Math.abs(f.d) < 40) {
      const [rx, rz] = p.directionAt(f.s);
      wrong = this.wrongWay.update(dt, tx, tz, speed, rx, rz);
      // nearing the closed road, heading back along it (measured along the road: a
      // winding road can bring the straight closed line close beside you going forward)
      closing = f.s - p.boundary < 160 && tx * rx + tz * rz < -1;
    } else {
      this.wrongWay.update(dt, 0, 0, 0, 1, 0);
      // off across country: by the line itself
      closing = p.ahead(this.x, this.z) < 160 && tx * p.line.ax + tz * p.line.az < -1;
    }
    this.warning = closing ? "closed" : wrong ? "wrong-way" : null;
  }
}
