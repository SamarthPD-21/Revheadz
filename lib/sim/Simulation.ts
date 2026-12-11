import type { GearboxType, VehicleConfig } from "../vehicles/types";
import { Engine } from "./Engine";
import { Gearbox } from "./Gearbox";
import { LowFreqStore } from "./LowFreqStore";
import { pexp } from "./portableMath";
import type { RoadModel, SimEvent, SimInput, SimListener, SimState } from "./types";

/** Fixed simulation step: identical behaviour on 60 Hz phones and 144 Hz monitors. */
export const STEP = 1 / 120;

const THROTTLE_TAU = 0.06;
const LOAD_TAU = 0.08;
const CRANK_S = 0.8;
const CRANK_RPM = 250;
/** Short ignition pulses; the pedal and clutch stay where the driver put them. */
const CUT_MIN_S = 0.02;
const CUT_MAX_S = 0.075;
const CUT_POWER = 0.15;
const cutDrop = (limiterRpm: number) => Math.max(120, limiterRpm * 0.018);
const BACKFIRE_WINDOW_S = 0.6;
/** A lift only counts as "coasting" (and may pop) if the throttle stays shut this long without a gear change. */
const LIFT_CONFIRM_S = 0.25;
const AIR_DENSITY = 1.2;
const ROLLING_RESISTANCE = 0.015;
const G = 9.81;
const MAX_FRAME_S = 0.1;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const smoothstep = (x: number) => x * x * (3 - 2 * x);

/**
 * How each kind of gearbox changes gear: the torque-cut (or clutch handover) phase, then the
 * engagement. `carry` is the share of drive that keeps reaching the wheels during the first phase:
 * nothing through an open clutch or a dog-box cut; most of it through a dual-clutch handover or a
 * torque converter's overlap. `selfShift`: the box changes down on its own when the revs sag
 * (and an automatic kicks down when you floor it).
 */
const SHIFT_STYLE = {
  manual: { cutScale: 1, engageS: 0.16, crack: false, pullDown: 0, carry: 0, selfShift: false },
  dct: { cutScale: 1, engageS: 0.05, crack: true, pullDown: 1, carry: 0.6, selfShift: true },
  amt: { cutScale: 1, engageS: 0.07, crack: true, pullDown: 0.6, carry: 0, selfShift: true },
  sequential: { cutScale: 0.6, engageS: 0.035, crack: true, pullDown: 1, carry: 0, selfShift: false },
  auto: { cutScale: 1, engageS: 0.14, crack: false, pullDown: 1, carry: 0.45, selfShift: true },
} as const;
/** Torque converter: torque multiplication at stall, and the speed ratio where it couples (1:1). */
const TC_STALL_GAIN = 2;
const TC_COUPLING = 0.85;

interface ShiftPlan {
  direction: "up" | "down";
  /** Seconds left with drive torque cut / clutch open. */
  cut: number;
  cutTotal: number;
  /** Seconds left of clutch engagement (rpm blends to the wheels, torque ramps back). */
  engage: number;
  engageTotal: number;
  /** DCT/quickshifter: clutches drag the engine to the new gear speed during the cut. */
  pullDown: number;
  /** Rpm at the start of engagement, blended towards the wheel speed. */
  engageFrom: number;
}

export class Simulation {
  readonly state: SimState = {
    rpm: 0,
    throttle: 0,
    load: 0,
    gear: 0,
    speedKmh: 0,
    ignition: "off",
    limiterActive: false,
    shifting: false,
    boost: 0,
  };
  readonly input: SimInput = { throttle: 0, brake: 0 };
  /**
   * Drag launch: while set, pulling away slips the clutch at this rpm (instead of a gentle
   * part-throttle slip) until the wheels catch up. Off (null) for normal driving.
   */
  launchSlipRpm: number | null = null;
  /**
   * Driving with a clutch you work yourself (manual or sequential, shifting by hand): the
   * engine dies if it's dragged below idle in gear. Off on the strip.
   */
  canStall = false;
  /**
   * The real car (Cruise): its own engine curve, weight, aero, drivetrain losses and the inertia
   * of everything that spins. Unset on the strip, which keeps its own tuning.
   */
  model: RoadModel | null = null;
  /** Staged races keep their calibrated two-step and shift-cue cut. */
  raceLimiter = false;
  readonly store = new LowFreqStore();

  private readonly engine: Engine;
  private readonly gearbox: Gearbox;
  private readonly listeners = new Set<SimListener>();
  private speedMs = 0;
  private freeRpm = 0;
  private shift: ShiftPlan | null = null;
  private crankTimer = 0;
  private fuelCutTimer = 0;
  private fuelCutElapsed = 0;
  private backfireArmed = false;
  private pops: number[] = [];
  /** Seconds left before a lift-off is confirmed as coasting; 0 = no lift pending. */
  private liftPending = 0;
  private liftRpm = 0;
  /** True while genuinely coasting (lift confirmed, no shift, throttle shut). */
  private coasting = false;
  /** Brake pedal after smoothing (a real pedal and brake system don't go 0 to 100% instantly). */
  private brake = 0;
  private accumulator = 0;
  private idleNoise = 0;
  private noiseSeed = 12345;
  /** Automatic throttle blip applied to the free engine during a downshift. */
  private blip = 0;
  /** 0-1 clutch engagement after a shift; scales drive torque. */
  private engageProgress = 1;
  private readonly style: (typeof SHIFT_STYLE)[GearboxType];
  /** Raw throttle input last step, to spot a stab to the floor (kickdown). */
  private prevPedal = 0;
  /** How much faster the driven wheels turn than the road, as a fraction (wheelspin). */
  private wheelSlip = 0;
  private stallTimer = 0;
  private warmth = 0;
  private startWarmth = 0;
  private catchTime = 10;
  private shiftCooldown = 0;
  private driveline = 0;

  get automaticReady(): boolean {
    return this.shiftCooldown <= 0;
  }

  private torque(at: number, pedal: number, lag: number, scale: number): number {
    return this.model ? this.model.torque(at) * pedal * lag : this.engine.torque(at, pedal) * scale;
  }

  private toWheels(nm: number, gear: number): number {
    return this.model ? nm * this.gearbox.totalRatio(gear) * this.model.efficiency / this.cfg.gearbox.wheelRadiusM : this.gearbox.wheelForce(nm, gear);
  }

  constructor(
    private readonly cfg: VehicleConfig,
    private readonly rng: () => number = Math.random,
  ) {
    this.engine = new Engine(cfg.engine);
    this.gearbox = new Gearbox(cfg.gearbox);
    this.style = SHIFT_STYLE[cfg.gearbox.type ?? "manual"];
  }

  subscribe(listener: SimListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: SimEvent) {
    this.listeners.forEach((l) => l(event));
  }

  // ---- commands -----------------------------------------------------------

  toggleIgnition(): void {
    const s = this.state;
    if (s.ignition === "off") {
      s.ignition = "cranking";
      this.crankTimer = 0;
      this.startWarmth = this.warmth;
      s.startProgress = 0;
      this.shift = null;
      s.shifting = false;
      this.fuelCutTimer = 0;
      this.blip = 0;
      this.emit({ type: "start" });
    } else {
      s.ignition = "off";
      s.startProgress = 0;
      this.pops.length = 0;
      this.emit({ type: "stop" });
    }
    this.publish();
  }

  shiftUp(): void {
    if (this.state.gear >= this.gearbox.maxGear) return;
    this.changeGear(this.state.gear + 1, "up");
  }

  shiftDown(): void {
    // In Cruise's H-pattern, one downshift from neutral selects reverse.
    if (this.model && this.state.gear === 0) {
      this.reverse();
      return;
    }
    const next = this.state.gear - 1;
    if (next < (this.model ? -1 : 0)) return;
    if (next === -1 && this.speedKmh() > 1) return;
    // Like a real ECU, refuse a downshift that would over-rev the engine.
    if (next > 0 && this.gearbox.rpmFromSpeed(this.speedKmh(), next) > this.cfg.engine.redlineRpm) return;
    this.changeGear(next, "down");
  }

  /** Select reverse in Cruise. The car must be stopped or nearly stopped. */
  reverse(): void {
    if (!this.model || this.speedKmh() > 1 || this.state.gear === -1) return;
    this.changeGear(-1, "down");
  }

  neutral(): void {
    if (this.state.gear === 0) return;
    this.changeGear(0, "down");
  }

  private changeGear(gear: number, direction: "up" | "down") {
    const s = this.state;
    if (this.shift && this.shift.cut > 0) return; // mid-shift: wait for the gear to go in
    const loaded = s.throttle > 0.6 && s.ignition === "running";
    this.liftPending = 0; // a shift means the lift was for the gear change, not a coast
    this.coasting = false;
    this.pops.length = 0;
    this.freeRpm = s.rpm;
    if (gear === 0 || s.ignition !== "running") {
      // neutral, or the engine isn't running: the lever just moves, there's nothing to cut or blend
      this.shift = null;
      s.shifting = false;
    } else {
      const style = this.style;
      const duration = this.model && this.cfg.gearbox.type === "dct"
        ? clamp(this.gearbox.shiftTimeS, 0.08, 0.15) : this.gearbox.shiftTimeS * style.cutScale;
      const cut = this.model && this.cfg.gearbox.type === "dct" ? duration * 0.65 : duration;
      this.shift = {
        direction,
        cut,
        cutTotal: cut,
        engage: this.model && this.cfg.gearbox.type === "dct" ? duration * 0.35 : style.engageS,
        engageTotal: this.model && this.cfg.gearbox.type === "dct" ? duration * 0.35 : style.engageS,
        pullDown: style.pullDown,
        engageFrom: s.rpm,
      };
      s.shifting = true;
      if (style.crack && direction === "up" && loaded && s.gear > 0) this.emit({ type: "shiftCrack" });
    }
    this.shiftCooldown = this.model ? 1.2 : 0;
    s.gear = gear;
    this.emit({ type: "shift", direction });
    this.publish();
  }

  /** A knock (running into a guardrail): the car's speed is cut to this share of what it was. */
  bump(share: number): void {
    this.speedMs *= Math.min(1, Math.max(0, share));
  }

  // ---- stepping -----------------------------------------------------------

  /** Advances by a real frame time using fixed steps. */
  advance(frameDtS: number): void {
    this.accumulator += Math.min(frameDtS, MAX_FRAME_S);
    while (this.accumulator >= STEP) {
      this.step(STEP);
      this.accumulator -= STEP;
    }
  }

  step(dt: number): void {
    const s = this.state;
    const eng = this.cfg.engine;
    this.shiftCooldown = Math.max(0, this.shiftCooldown - dt);
    s.shiftImpulse = (s.shiftImpulse ?? 0) * pexp(-dt * 18);
    this.warmth = clamp(this.warmth + dt * (s.ignition === "running" ? 1 / 45 : -1 / 240), 0, 1);

    // brake pressure builds over ~0.15 s and releases over ~0.08 s
    const brakeTarget = clamp(this.input.brake, 0, 1);
    this.brake += (brakeTarget - this.brake) * (1 - pexp(-dt / (brakeTarget > this.brake ? 0.15 : 0.08)));

    // 1. smooth raw input
    const target = s.ignition === "running" ? clamp(this.input.throttle, 0, 1) : 0;
    s.throttle += (target - s.throttle) * (1 - pexp(-dt / THROTTLE_TAU));

    // ignition sequence
    if (s.ignition === "cranking") {
      this.crankTimer += dt;
      this.freeRpm += (CRANK_RPM - this.freeRpm) * Math.min(1, dt * 12);
      const crankDuration = this.model ? 0.95 - 0.3 * this.startWarmth + Math.min(0.12, eng.cylinders * 0.01) : CRANK_S;
      s.startProgress = clamp(this.crankTimer / crankDuration, 0, 1);
      if (this.crankTimer >= crankDuration) {
        s.ignition = "running";
        this.catchTime = 0;
        this.freeRpm = eng.idleRpm + (this.model ? Math.min(800, eng.idleRpm * 0.65) * (1 - 0.35 * this.startWarmth) : eng.idleRpm * 0.35);
        this.publish();
      }
    }
    const running = s.ignition === "running";

    // Automated boxes change down on their own when the revs sag (rolling to a stop in 5th lands
    // in 1st), and a torque-converter automatic kicks down a gear when you stab the throttle.
    if (running && !this.shift && this.automaticReady && this.style.selfShift && s.gear > 1) {
      const now = this.gearbox.rpmFromSpeed(this.speedKmh(), s.gear);
      const below = this.gearbox.rpmFromSpeed(this.speedKmh(), s.gear - 1);
      const sagging = now < eng.idleRpm * 1.1;
      const kick = !this.model && this.cfg.gearbox.type === "auto" && this.input.throttle > 0.9 && this.prevPedal < 0.5 && now < eng.redlineRpm * 0.5 && below < eng.redlineRpm * 0.85;
      if (sagging || kick) this.changeGear(s.gear - 1, "down");
    }
    this.prevPedal = this.input.throttle;

    const softLimiter = !this.raceLimiter && (s.gear !== 0 || Boolean(this.model));
    // fuel cut / limiter: hold the cut until the revs have dropped back (or time runs out)
    if (this.fuelCutTimer > 0) {
      this.fuelCutTimer -= dt;
      this.fuelCutElapsed += dt;
      const droppedBack = this.engine.rpm <= eng.limiterRpm - (softLimiter ? 120 : cutDrop(eng.limiterRpm));
      if (this.fuelCutElapsed >= (softLimiter ? 0.012 : CUT_MIN_S) && droppedBack) this.fuelCutTimer = 0;
    }
    const fuelCut = this.fuelCutTimer > 0;
    s.limiterActive = fuelCut;
    const inCut = Boolean(this.shift && this.shift.cut > 0);
    const coupled = softLimiter && s.gear !== 0 && !this.shift;
    const band = 200;
    const headroom = clamp((eng.limiterRpm - this.engine.rpm) / band, 0, 1);
    const torqueShare = coupled ? smoothstep(headroom) * (fuelCut ? 0.85 : 1) : softLimiter && fuelCut ? CUT_POWER : 1;
    const effThrottle = running && !inCut ? s.throttle * (!softLimiter && fuelCut ? CUT_POWER : 1) : 0;
    const firingThrottle = effThrottle * torqueShare;

    const gear = s.gear;
    // spinning wheels turn the gearbox faster than the road speed says
    const couplingSpeed = running ? Math.max(0, this.speedMs * 3.6 * (gear === -1 ? -1 : 1)) : this.speedKmh();
    const wheelRpm = gear !== 0 ? this.gearbox.rpmFromSpeed(couplingSpeed, gear) : 0;
    const locked = this.wheelSlip ? wheelRpm * (1 + this.wheelSlip) : wheelRpm;
    let rpm: number;
    let clutchLocked = false;
    // torque converter slipping: its torque multiplication, 1 when coupled
    let converterGain = 1;

    if (s.ignition === "cranking") {
      rpm = this.freeRpm;
    } else if (!running) {
      // engine off: decays in neutral, follows the wheels in gear
      this.freeRpm = Math.max(0, this.freeRpm - this.freeRpm * dt * 6);
      rpm = gear !== 0 ? locked : this.freeRpm;
    } else if (this.shift && this.shift.cut > 0) {
      // Phase 1: torque cut / clutch open. The engine is free: it falls under its own
      // braking on an upshift, or gets an automatic rev-matching blip on a downshift.
      const sh = this.shift;
      sh.cut -= dt;
      const target = clamp(locked, eng.idleRpm, eng.limiterRpm);
      if (sh.direction === "down") {
        const err = (target * 1.03 - this.freeRpm) / (eng.redlineRpm - eng.idleRpm);
        this.blip = clamp(err * 6, 0, 1);
      } else {
        this.blip = 0;
      }
      this.freeRpm += this.engine.freeRpmRate(this.freeRpm, this.blip) * dt;
      if (sh.pullDown > 0) {
        // dual clutch / quickshifter: the oncoming clutch drags the engine to the new gear's speed
        this.freeRpm += (target - this.freeRpm) * Math.min(1, dt / Math.max(sh.cut, dt)) * sh.pullDown;
      }
      if (sh.cut <= 1e-9) {
        if (this.model && this.cfg.gearbox.type === "dct") sh.engage += sh.cut;
        sh.cut = 0;
        sh.engageFrom = this.freeRpm;
      }
      rpm = this.freeRpm;
    } else if (this.shift) {
      // Phase 2: clutch engagement. Rpm blends onto the wheel speed; torque ramps back in.
      const sh = this.shift;
      sh.engage -= dt;
      this.blip = 0;
      const p = smoothstep(clamp(1 - sh.engage / sh.engageTotal, 0, 1));
      const target = Math.max(this.launchSlipRpm ?? eng.idleRpm, locked);
      rpm = sh.engageFrom + (target - sh.engageFrom) * p;
      this.freeRpm = rpm;
      this.engageProgress = p;
      if (sh.engage <= 1e-9) {
        if (this.model && sh.direction === "up" && gear > 1 && s.throttle > 0.6) {
          s.shiftImpulse = s.throttle * (this.cfg.gearbox.type === "auto" ? 0.15 : this.cfg.gearbox.type === "dct" ? 0.35 : 0.7);
        }
        this.shift = null;
        s.shifting = false;
        this.engageProgress = 1;
      }
    } else if (gear === 0 || (this.model && (this.input.clutch ?? 0) > 0.9 && !this.style.selfShift)) {
      this.freeRpm += this.engine.freeRpmRate(this.freeRpm, firingThrottle) * dt;
      rpm = this.freeRpm;
    } else if (this.cfg.gearbox.type === "auto") {
      // In gear through a torque converter. It lets the engine run up towards its stall speed
      // against a slow-turning gearbox, multiplying torque as it slips, and couples (its lock-up
      // clutch closes) once the gearbox catches up. A drag launch is a brake-torque launch: the
      // converter holds the revs at stall at most.
      const stall = this.cfg.gearbox.stallRpm ?? eng.idleRpm + 0.3 * (eng.redlineRpm - eng.idleRpm);
      const launch = this.launchSlipRpm;
      const want = launch !== null && effThrottle > 0.5 ? Math.min(launch, stall) : eng.idleRpm + effThrottle * (stall - eng.idleRpm);
      const lockRpm = launch !== null ? want : Math.max(eng.idleRpm * 1.15, want * 0.72);
      const bite = smoothstep(clamp(locked / lockRpm, 0, 1));
      const slipRpm = launch !== null ? want : want + (lockRpm - want) * bite;
      if (locked >= lockRpm) {
        clutchLocked = true;
        this.freeRpm = locked;
        rpm = locked;
      } else {
        this.freeRpm += (slipRpm - this.freeRpm) * Math.min(1, dt * 8);
        rpm = this.freeRpm;
        const ratio = rpm > 0 ? locked / rpm : 0;
        if (ratio < TC_COUPLING) converterGain = 1 + (TC_STALL_GAIN - 1) * (1 - ratio / TC_COUPLING);
      }
    } else {
      // In gear. Slip the clutch at crawling speed so the engine never stalls.
      // (on the road a driver pulling away hard holds the revs up where the engine pulls, and lets
      // the clutch bite fully only once the car has caught up)
      const roadLaunch = this.model && this.launchSlipRpm === null ? this.model.launchRpm : null;
      const launch = this.launchSlipRpm ?? roadLaunch;
      const desired = launch !== null && effThrottle > 0.5 ? eng.idleRpm + (launch - eng.idleRpm) * Math.min(1, (effThrottle - 0.5) * 2.5) : eng.idleRpm + effThrottle * 0.35 * (eng.redlineRpm - eng.idleRpm);
      const lockRpm = this.launchSlipRpm !== null
        ? Math.max(eng.idleRpm * 1.15, Math.min(desired, this.launchSlipRpm))
        : Math.max(eng.idleRpm * 1.15, desired * 0.72);
      // As the clutch bites, road load pulls the flare down towards lockup. A fixed
      // launch target holds one note all the way out of a junction, especially in an F1.
      const bite = smoothstep(clamp(locked / lockRpm, 0, 1));
      const slipRpm = this.launchSlipRpm !== null ? desired : desired + (lockRpm - desired) * bite;
      if (locked >= lockRpm) {
        clutchLocked = true;
        this.freeRpm = locked;
        rpm = locked;
      } else {
        this.freeRpm += (slipRpm - this.freeRpm) * Math.min(1, dt * 10);
        rpm = this.freeRpm;
      }
    }

    if (running) {
      if (this.model && !clutchLocked && !this.shift && s.throttle < 0.05) {
        const catchIdle = eng.idleRpm + Math.min(650, eng.idleRpm * 0.55) * pexp(-this.catchTime * 2.5) * (1 - 0.35 * this.startWarmth);
        this.freeRpm = Math.max(this.freeRpm, catchIdle);
        rpm = Math.max(rpm, catchIdle);
      }
      this.catchTime += dt;
      rpm = clamp(rpm, eng.idleRpm, eng.limiterRpm);
      // a real idle never sits dead still: slow, small governor hunting near idle
      this.idleNoise += ((this.noiseSeed = (this.noiseSeed * 16807) % 2147483647) / 2147483647 * 2 - 1 - this.idleNoise) * Math.min(1, dt * 5);
      const nearIdle = Math.max(0, 1 - (rpm - eng.idleRpm) / (eng.idleRpm * 0.5));
      rpm += eng.idleRpm * 0.006 * (0.5 + 0.5 * this.idleNoise) * nearIdle;
      this.freeRpm = Math.min(this.freeRpm, eng.limiterRpm);
      if (effThrottle > 0.05 && rpm >= eng.limiterRpm - (coupled ? band : 1) && this.fuelCutTimer <= 0) {
        this.fuelCutTimer = softLimiter ? 0.025 + this.rng() * 0.008 : CUT_MAX_S + this.rng() * 0.03;
        this.fuelCutElapsed = 0;
        s.limiterActive = true;
        this.emit({ type: "limiter" });
      }
    }

    // turbo: boost builds with rpm and throttle, with lag; it fattens the torque
    const turbo = this.cfg.turbo;
    if (turbo) {
      const spool = clamp((rpm - turbo.spoolRpm) / (eng.redlineRpm * 0.45), 0, 1);
      const target = running ? spool * effThrottle : 0;
      s.boost += (target - s.boost) * (1 - pexp(-dt / turbo.lagS));
    }
    const torqueScale = turbo ? 0.65 + 0.45 * s.boost : 1;
    const model = this.model;
    // the real curve is drawn at full boost; while the turbo is still spooling it gives less
    let lag = 1;
    if (model && turbo) {
      const spool = clamp((rpm - turbo.spoolRpm) / (eng.redlineRpm * 0.45), 0, 1) * effThrottle;
      if (spool > 0.02) lag = 0.7 + 0.3 * Math.min(1, s.boost / spool);
    }

    // 2. road speed (drive: what the engine puts through the wheels; force: everything)
    let drive = 0;
    let force = 0;
    let resistance = 0;
    const clutchShare = 1 - clamp(this.input.clutch ?? 0, 0, 1);
    const engaging = Boolean(this.shift && this.shift.cut <= 0);
    if (gear !== 0 && running && inCut && this.style.carry > 0 && this.shift?.direction === "up") {
      // a dual-clutch handover or a converter's overlap: most of the drive keeps flowing mid-shift
      const pedal = s.throttle * (fuelCut ? CUT_POWER : 1);
      drive += this.toWheels(this.torque(rpm, pedal, lag, torqueScale), gear) * this.style.carry;
    }
    if (gear !== 0 && running && !inCut) {
      const clutch = engaging ? this.engageProgress : 1;
      drive += this.toWheels(this.torque(rpm, firingThrottle, lag, torqueScale) * converterGain, gear) * clutch;
      if (clutchLocked) {
        const braking = this.toWheels(this.engine.brakingTorque(rpm), gear) * (1 - effThrottle) * clutchShare;
        if (model) resistance += braking;
        else force -= braking;
      }
    }
    if (model) {
      const tension = running && gear !== 0 && (!inCut || this.style.carry > 0) && s.throttle > 0.025 && clutchShare > 0.9 ? 1 : 0;
      this.driveline += (tension - this.driveline) * (1 - pexp(-dt / 0.025));
      drive *= this.driveline;
    }
    // the tyres can only put down so much: past that, the wheels spin and the revs flare
    const traction = this.input.traction;
    if (traction !== undefined) {
      let slip = 0;
      // traction control trims the power to what the tyres hold, at the few percent of slip where
      // they grip best; without it they spin up, and a spinning tyre grips less until it's eased off
      const tc = this.input.tc !== false;
      const limit = !tc && this.wheelSlip > 0.1 ? traction * 0.8 : traction;
      if (drive > limit) {
        const excess = (drive - limit) / Math.max(1, limit);
        slip = tc ? Math.min(0.08, 0.03 + excess * 0.2) : Math.min(0.5, 0.05 + excess * 0.6);
        drive = limit;
      }
      this.wheelSlip += (slip - this.wheelSlip) * Math.min(1, dt * 6);
      if (this.wheelSlip < 1e-4) this.wheelSlip = 0;
      s.wheelspin = this.wheelSlip / 0.5;
    }
    // an electronic limiter eases the power off as the car reaches it
    if (gear === -1) drive *= clamp((25 + this.speedMs * 3.6) / 2, 0, 1);
    else if (model?.topKmh) drive *= clamp((model.topKmh - this.speedMs * 3.6) / 3, 0, 1);
    force += drive * (gear === -1 ? -1 : 1) * clutchShare;
    const mass = model ? model.massKg : this.cfg.dynamics.massKg;
    const v = Math.abs(this.speedMs);
    s.locked = false;
    s.abs = false;
    if (model || v > 0) {
      const drag = 0.5 * AIR_DENSITY * (model ? model.cdA : this.cfg.dynamics.cdA) * v * v;
      if (model) {
        resistance += drag;
        resistance += ROLLING_RESISTANCE * mass * G;
      } else {
        force -= drag;
        force -= ROLLING_RESISTANCE * mass * G;
      }
      // progressive braking that eases off in the last metre per second, so stops aren't abrupt
      const ease = 0.35 + 0.65 * Math.min(1, v / 1.5);
      let braking = this.brake * ease * mass * (model ? model.brakeDecel : this.cfg.dynamics.brakeDecel);
      // past what the tyres can take, ABS holds them at the edge; without it the wheels lock and
      // slide, which stops the car worse (and they can't steer)
      const brakeGrip = this.input.brakeGrip;
      if (brakeGrip !== undefined && braking > brakeGrip && v > 1) {
        if (this.input.abs === false) {
          braking = brakeGrip * 0.75;
          s.locked = true;
        } else {
          braking = brakeGrip * 0.95;
          s.abs = true;
        }
      }
      // the parking brake: hauls hard on the rear wheels, locking them regardless of ABS
      if (this.input.handbrake) {
        braking += mass * (model ? model.brakeDecel : this.cfg.dynamics.brakeDecel) * 0.85;
        s.locked = v > 1; // (a crawl isn't a skid)
        s.abs = false;
      }
      if (model) {
        resistance += braking;
        if (this.input.resist) resistance += Math.abs(this.input.resist);
      } else {
        force -= braking;
        if (this.input.resist) force -= this.input.resist;
      }
    }
    if (model && !running && gear !== 0 && this.cfg.gearbox.type !== "auto") {
      // Compression holds at rest, then weakens as the crank turns past each compression stroke.
      const hold = this.toWheels(this.torque(eng.idleRpm, 0.3, lag, torqueScale), gear) * clutchShare;
      resistance += hold / (1 + v * 3);
      clutchLocked = clutchShare > 0.99;
    }
    // gravity along a slope (only off the flat strip: the drag races never set it)
    const grade = this.input.grade;
    // sin(atan(grade)), written with sqrt: exact in every browser, like the rest of the physics
    if (grade) force -= (mass * G * grade) / Math.sqrt(1 + grade * grade);
    // everything that spins has to be spun up as well: the wheels always, the engine through the
    // gears when the clutch is in (in 1st that's like a few hundred kg more to push)
    let inertia = mass;
    if (model) {
      const r = this.cfg.gearbox.wheelRadiusM;
      const n = clutchLocked && gear !== 0 ? this.gearbox.totalRatio(gear) : 0;
      inertia += (model.wheelInertia + model.engineInertia * n * n * model.efficiency) / (r * r);
    }
    if (model) {
      const driven = this.speedMs + (force / inertia) * dt;
      this.speedMs = Math.sign(driven) * Math.max(0, Math.abs(driven) - (resistance / inertia) * dt);
    } else {
      this.speedMs = Math.max(0, this.speedMs + (force / inertia) * dt);
    }

    // re-derive rpm from the updated speed when the clutch is locked
    if (clutchLocked) {
      const wheels = this.gearbox.rpmFromSpeed(this.speedKmh(), gear);
      rpm = clamp(this.wheelSlip ? wheels * (1 + this.wheelSlip) : wheels, eng.idleRpm, eng.limiterRpm);
    }

    // stalling: with a clutch pedal and no one dipping it, the engine dies when the wheels drag
    // it well below idle: braking to a stop in gear, pulling away in too high a gear, or
    // lugging along in a tall gear off the throttle (1st and 2nd slip the clutch, like a driver)
    if (this.canStall && running && gear > 0 && !this.shift && !this.style.selfShift) {
      const dragged = this.gearbox.rpmFromSpeed(this.speedKmh(), gear) < eng.idleRpm * 0.7;
      const bogging = (this.input.clutch ?? 0) < 0.1 && dragged && (this.brake > 0.2 || gear >= 3 || (gear >= 2 && s.throttle < 0.05));
      this.stallTimer = bogging ? this.stallTimer + dt : 0;
      if (this.stallTimer > 0.5) {
        this.stallTimer = 0;
        s.ignition = "off";
        this.pops.length = 0;
        this.emit({ type: "stall" });
        this.emit({ type: "stop" });
        this.publish();
        return;
      }
    } else this.stallTimer = 0;

    // 3. load
    const rising = clamp((rpm - this.engine.rpm) / dt / 3000, 0, 1);
    // the downshift blip is audible: it drives the on-load layer like a real throttle stab
    // (through a handover the engine stays loaded, so it doesn't sound like a lift)
    const loadTarget = inCut ? Math.max(this.blip * 0.9, this.style.carry * s.throttle) : fuelCut ? 0.08 : effThrottle > 0.02 ? s.throttle * (0.4 + 0.6 * rising) : 0;
    s.load += (loadTarget - s.load) * (1 - pexp(-dt / LOAD_TAU));

    this.engine.rpm = rpm;
    // with the ignition off the rev counter has no power: it reads nothing even if the car
    // rolls in gear and turns the engine over
    s.rpm = s.ignition === "off" ? 0 : rpm;
    s.speedKmh = this.speedMs * 3.6 * (gear === -1 ? -1 : 1);

    // 4. events
    this.updateBackfire(dt, running);
    this.publish();
  }

  private speedKmh(): number {
    return Math.abs(this.speedMs) * 3.6;
  }

  private updateBackfire(dt: number, running: boolean) {
    const s = this.state;
    const eng = this.cfg.engine;
    if (s.throttle > 0.6) this.backfireArmed = true;
    if (this.backfireArmed && s.throttle < 0.1) {
      this.backfireArmed = false;
      if (running) {
        this.liftPending = LIFT_CONFIRM_S;
        this.liftRpm = s.rpm;
        // a turbo vents the moment you lift, shift or not
        if (s.boost > 0.4) this.emit({ type: "blowoff" });
      }
    }
    // Lifting to change gear is not coasting: lift sounds only happen if the throttle
    // stays shut with no shift (a shift clears liftPending).
    if (this.liftPending > 0) {
      if (s.throttle > 0.1 || !running) this.liftPending = 0;
      else if ((this.liftPending -= dt) <= 0) {
        this.liftPending = 0;
        this.coasting = true;
        if (this.liftRpm > 0.6 * eng.redlineRpm) {
          const count = 1 + Math.floor(this.rng() * 3);
          for (let i = 0; i < count; i++) this.pops.push(this.rng() * BACKFIRE_WINDOW_S);
        }
      }
    }
    if (s.throttle > 0.1 || !running || s.shifting) this.coasting = false;
    // overrun crackle: unburnt fuel popping in the exhaust while coasting at high revs
    const crackle = eng.crackle ?? 0;
    if (this.coasting && crackle > 0 && s.rpm > 0.45 * eng.redlineRpm) {
      const rate = crackle * 8 * ((s.rpm / eng.redlineRpm - 0.45) / 0.55); // pops per second, up to ~8 at redline
      if (this.rng() < rate * dt) this.emit({ type: "crackle" });
    }
    for (let i = this.pops.length - 1; i >= 0; i--) {
      this.pops[i] -= dt;
      if (this.pops[i] <= 0) {
        this.pops.splice(i, 1);
        if (running) this.emit({ type: "backfire" });
      }
    }
  }

  private publish() {
    this.store.set(this.state.gear, this.state.ignition);
  }
}
