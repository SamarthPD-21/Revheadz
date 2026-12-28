import { filterSteering } from "../input/steering";
import type { Simulation } from "../sim/Simulation";
import type { VehicleConfig } from "../vehicles/types";
import { SpeedHold, autoShift, safeSpeedKmh } from "./autopilot";
import type { Impact } from "./carBody";
import { looseResistance, type Aids } from "./handling";
import type { Bend } from "./laneAssist";

/** How far ahead the autopilot looks for bends, m. */
const AHEAD_M = 260;
/** How fast a held pedal moves the autopilot's set speed, km/h per second. */
const NUDGE_KMH_PER_S = 40;
/** The autopilot's set speed stays between these, km/h (and within what the car can do). */
const SET_MIN_KMH = 30;
const SET_MAX_KMH = 320;

/** What the driver is asking for this frame. Reused by the caller: nothing here is kept. */
export interface DriveControls {
  throttle: number;
  brake: number;
  handbrake: boolean;
  /** Where the wheel is wanted, -1 to 1 (+ to the right), before it is filtered. */
  steer: number;
}

/** The settings that change how the car drives. */
export interface DriveSettings {
  autopilot: boolean;
  gears: "manual" | "auto";
  /** Use the car's own driver aids rather than `aids`. */
  aidsAsBuilt: boolean;
  aids: Aids;
}

/** The car on the road, as far as its engine is concerned. */
export interface DrivenCar {
  readonly surface: { airborne?: boolean; offRoad: boolean; depth: number; blocked: boolean; drag?: number };
  /** Slope along the car, rise per metre. */
  readonly grade: number;
  /** The most the driven tyres can put down, and all of them can take on the brakes, N. */
  readonly traction: number;
  readonly brakeGrip: number;
  /** What the tyres take off the speed through bends and slides, N. */
  readonly scrub: number;
  /** Stability control is catching the car. */
  readonly escActive: boolean;
  readonly lateralAccel: number;
  /** The aids the car was built with. */
  readonly carAids: Aids;
  /** The aids in use. */
  aids: Aids | null;
  bendAhead(ahead: number): Bend[];
  syncAutoSteer(autopilot: boolean, running: boolean): void;
  takeImpact(): Impact | null;
}

export interface DriveStart {
  /** The speed the autopilot is set to hold, km/h. */
  setKmh: number;
  /** The car's top speed, km/h. */
  maxKmh: number;
  /** What the drive clock reads at the start, s. */
  clockS: number;
}

/**
 * Joins the engine to the road. Each frame, `before` works out what the driver, the autopilot, the
 * driver aids and the ground ask of the engine and runs it; the car is then moved at the speed that
 * gives, and `impact` takes off what any knock on the way cost.
 */
export class DriveStep {
  private readonly hold = new SpeedHold();
  private readonly mostKmh: number;
  private setSpeed: number;
  private clock: number;
  private lastShift = 0;
  private filteredSteer = 0;

  constructor(
    private readonly sim: Simulation,
    private readonly vehicle: VehicleConfig,
    private readonly car: DrivenCar,
    { setKmh, maxKmh, clockS }: DriveStart,
  ) {
    this.setSpeed = setKmh;
    this.mostKmh = Math.min(SET_MAX_KMH, maxKmh);
    this.clock = clockS;
  }

  /** The speed the autopilot is set to hold, km/h. */
  get setKmh(): number { return this.setSpeed; }

  /** Where the wheel is, -1 to 1. */
  get steer(): number { return this.filteredSteer; }

  /** Runs the engine for a frame of `dt` seconds. Call before the car is moved, and not while paused. */
  before(dt: number, controls: DriveControls, settings: DriveSettings): void {
    const { sim, car } = this;
    const { input, state } = sim;
    this.clock += dt;
    input.throttle = controls.throttle;
    input.brake = controls.brake;
    input.handbrake = controls.handbrake;
    const running = state.ignition === "running";
    if (settings.autopilot && running) {
      // the pedals set the speed it holds; it slows for bends it can see coming
      const nudge = (controls.throttle > 0.5 ? 1 : 0) - (controls.brake > 0.5 ? 1 : 0);
      if (nudge) this.setSpeed = Math.min(Math.max(SET_MIN_KMH, this.setSpeed + nudge * NUDGE_KMH_PER_S * dt), this.mostKmh);
      const pedals = this.hold.update(state.speedKmh, safeSpeedKmh(car.bendAhead(AHEAD_M), this.setSpeed), dt);
      input.throttle = pedals.throttle;
      input.brake = pedals.brake;
    }
    if (settings.autopilot || settings.gears === "auto") {
      this.lastShift = autoShift(sim, this.vehicle, input.throttle, this.clock, this.lastShift, car.lateralAccel);
    }
    // the autopilot steers along its lane; otherwise the wheel is all yours
    car.syncAutoSteer(settings.autopilot, running);
    const under = car.surface;
    const aids = settings.aidsAsBuilt ? car.carAids : settings.aids;
    car.aids = aids;
    input.tc = aids.tc;
    input.abs = aids.abs;
    input.grade = car.grade;
    // what the tyres can put down here, and take on the brakes (grip, weight on the wheels, slope)
    input.traction = car.traction;
    input.brakeGrip = car.brakeGrip;
    // with a clutch pedal and you on the gears, it can stall
    sim.canStall = settings.gears === "manual" && !settings.autopilot;
    // soft ground drags at the wheels (water much more, and deep water stops you dead), and the
    // tyres take speed off through bends and slides
    const classified = under.drag ?? (under.depth > 0 ? 0.35 : under.offRoad ? 0.07 : 0);
    const soft = under.airborne ? 0 : under.blocked ? 1.2 : classified;
    const mass = sim.model?.massKg ?? this.vehicle.dynamics.massKg;
    input.resist = looseResistance(mass, soft, state.speedKmh, under.blocked) + car.scrub;
    // stability control cuts the power while it's catching the car
    if (car.escActive) input.throttle *= 0.4;
    sim.advance(dt);
    this.filteredSteer = filterSteering(this.filteredSteer, controls.steer, state.speedKmh / 3.6, dt);
  }

  /** Takes the speed a knock cost off the car: by default any it has just had. Returns that knock. */
  impact(hit: Impact | null = this.car.takeImpact()): Impact | null {
    if (hit) this.sim.bump(hit.share);
    return hit;
  }
}
