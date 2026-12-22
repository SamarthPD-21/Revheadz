import { gripUnder, groundUnder, type Ground, type GripConditions } from "./grip";
import type { Footing } from "./ground";
import { stepHandling, type Aids, type Chassis, type Motion } from "./handling";
import { bendsAhead, laneAssist, type Bend, type LaneCar } from "./laneAssist";
import { KEEP_BEHIND, Progress, WrongWay } from "./progress";
import { railCheck, railResult, type RailCar, type RailResult, type RailSides } from "./railContact";
import { LANE_OFFSET, ROAD_VERSION, rightOf, roadHalfAt, type RoadPoint } from "./road";
import type { Stance } from "./stance";
import type { Landscape } from "./terrain";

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

/** What the driver is doing that moves the car (see the scene's Drive). */
export interface Controls {
  reverse?: boolean;
  steer: number;
  locked: boolean;
  wheelspin: number;
}

/** What a step is driven in: the weather and season, and the car's speed as smoothed by the scene. */
export interface DriveConditions extends GripConditions {
  /** Seconds driven so far. */
  time: number;
  /** The speed last step, m/s, never negative, and how fast it's rising, m/s². */
  speed: number;
  accel: number;
  /** Driver aids in use; null: the car's own. */
  aids: Aids | null;
}

/** What the tyres and the slope need to know of how the car stands. */
export type BodyStance = Readonly<Pick<Stance, "airborne" | "tiltR" | "heave">>;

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

/** An angle brought into -π..π (for turning the short way round). */
const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * The car as it travels: where it is, which way it points, how it's moving and how far along the
 * road it has got. It is held to the rails, the closed road and the water's edge here. How it
 * stands on the ground and how it's drawn are worked out elsewhere, from this.
 */
export class CarBody {
  /** Where it is, m, and which way it points, rad. */
  x = 0;
  z = 0;
  yaw = 0;
  /** How it's moving in its own frame. */
  readonly motion: Motion = { vy: 0, r: 0, delta: 0 };
  /** Distance along the road of the nearest road point (where the world is laid out from), m. */
  s = 0;
  /** What's under the middle of the car; null until it has been looked at. */
  footing: Footing | null = null;
  private readonly underCar = blankFooting();

  /** Where across the road the lane assist steers for (+ right of the centre line). */
  lane = LANE_OFFSET;
  /** When the driver last steered against the lane assist, on the clock of `DriveConditions.time`. */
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
  private readonly surface: Ground = { name: "Tarmac", mu: 1, loose: false };

  /** How far along the road the car has got: the world behind that is closed. */
  progress: Progress;
  private readonly wrongWay = new WrongWay();
  /** What the driver should be told about which way they're going. */
  warning: RoadWarning = null;
  /** Total distance driven, m. */
  distance = 0;

  /** Sets off from `start` metres along the road. `size` is read each step: the car's model will do. */
  constructor(
    private readonly land: Pick<Landscape, "road">,
    private readonly probe: BodyProbe,
    private readonly barriers: RailSides,
    public chassis: Chassis,
    public size: CarSize,
    start: number,
  ) {
    this.putOnRoad(start, LANE_OFFSET);
    this.progress = new Progress(land.road, start);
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
  ground(conditions: Readonly<GripConditions>): Readonly<Ground> {
    return groundUnder(this.footing, this.chassis, this.x, this.z, conditions, this.surface);
  }

  /** Grip under this car's tyres: the surface's, times what its tyres make of it. */
  grip(conditions: Readonly<DriveConditions>, stance: BodyStance): number {
    return gripUnder(this.ground(conditions), this.footing, this.chassis, this.x, this.z, conditions, stance.airborne, stance.heave.velocity, conditions.speed);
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
   * Moves the car: the tyre model turns steering into yaw and sideways slip, and the car goes
   * the way it's actually travelling, at `v` m/s. On autopilot it steers itself along its lane.
   * Returns what came of running into a rail (reused: the next step writes over it), or null.
   */
  move(drive: Readonly<Controls>, v: number, dt: number, conditions: Readonly<DriveConditions>, stance: BodyStance): Readonly<RailResult> | null {
    this.spin = drive.wheelspin;
    const direction = drive.reverse ? -1 : 1;
    const travelDirection = direction * (v < 0 ? -1 : 1);
    const assisted = this.autoSteer && !drive.reverse;
    const steer = assisted ? this.laneAssist(drive.steer, v, dt, conditions.time) : drive.steer;
    this.slide = stepHandling(this.motion, this.chassis, { vx: Math.abs(v), steer, accel: conditions.accel, mu: this.grip(conditions, stance), aids: conditions.aids ?? undefined, locked: drive.locked, wheelspin: drive.wheelspin, assisted, bank: stance.tiltR * travelDirection, loose: this.surface.loose }, dt);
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
    const over = Math.abs(stance.tiltR) - 0.5;
    if (over > 0 && !this.chassis.bike && !kept) {
      const down = -Math.sign(stance.tiltR);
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
  private laneAssist(input: number, v: number, dt: number, time: number): number {
    laneCar.x = this.x;
    laneCar.z = this.z;
    laneCar.yaw = this.yaw;
    laneCar.r = this.motion.r;
    laneCar.s = this.s;
    laneCar.time = time;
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
