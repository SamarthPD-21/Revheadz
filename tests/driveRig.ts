import { Color, Group } from "three";
import { CameraFade } from "../components/cruise/cameraFade";
import { buildCar, type CarModel } from "../components/cruise/carModel";
import type { CruiseScene, Look } from "../components/cruise/scene";
import { DEFAULTS, type Settings } from "../components/cruise/settings";
import { SpeedHold, autoShift, safeSpeedKmh } from "../lib/cruise/autopilot";
import { Barriers } from "../lib/cruise/barriers";
import type { Forecast } from "../lib/cruise/forecast";
import { GroundProbe } from "../lib/cruise/ground";
import { chassisOf } from "../lib/cruise/handling";
import { Progress } from "../lib/cruise/progress";
import { LANE_OFFSET, rightOf } from "../lib/cruise/road";
import { roadModel } from "../lib/cruise/specs";
import { wheelContacts, wheelSpots } from "../lib/cruise/stance";
import { Landscape } from "../lib/cruise/terrain";
import { filterSteering } from "../lib/input/steering";
import { STEP, Simulation } from "../lib/sim/Simulation";
import { loadConfig, seeded } from "./helpers";
import { sceneStub } from "./sceneStub";

/** The driver's inputs may change this many times a second: a frame boundary at 60, 90 and 144 Hz. */
export const TICKS_PER_S = 6;
/** Road laid before any drive starts: the nearest-road search depends on how much there is. */
export const ROAD_M = 24_000;
/** The most of it a drive may use up. */
const ROUTE_M = 4_000;

export interface RigOptions {
  car: string;
  seed: number;
  hz: number;
  startS: number;
  /** Cruise settings over the defaults (held at noon in clear weather unless told otherwise). */
  settings?: Partial<Settings>;
  /** Metres right of the centre line to start from. */
  lane?: number;
  /** Heading to start on, away from the road's own, rad (+ to the right). */
  turned?: number;
  /** Already rolling at this speed, in the gear that suits it; at rest in neutral otherwise. */
  kmh?: number;
  /** The speed the autopilot holds. */
  holdKmh?: number;
}

/** What the driver is doing until the next tick. */
export interface Controls {
  throttle?: number;
  brake?: number;
  steer?: number;
  handbrake?: boolean;
  /** Pull the lever into reverse as this tick starts. */
  reverse?: boolean;
}

const lands = new Map<number, Landscape>();
/** The world of a seed. Safe to share: everything it remembers follows from the road's length, which never changes. */
export function landOf(seed: number): Landscape {
  let land = lands.get(seed);
  if (!land) {
    land = new Landscape(seed);
    land.road.ensure(ROAD_M);
    lands.set(seed, land);
  }
  return land;
}

/** The car's textures are painted on a canvas, which Node doesn't have; only its shape matters here. */
export function carOf(cfg: ReturnType<typeof loadConfig>): CarModel {
  const paint: unknown = new Proxy({}, { get: () => () => ({ addColorStop() {} }), set: () => true });
  const had = Object.getOwnPropertyDescriptor(globalThis, "document");
  Object.defineProperty(globalThis, "document", { configurable: true, value: { createElement: () => ({ getContext: () => paint }) } });
  try {
    return buildCar(cfg);
  } finally {
    if (had) Object.defineProperty(globalThis, "document", had);
    else Reflect.deleteProperty(globalThis, "document");
  }
}

/** The simulation's private side, for starting a drive already on the move. */
interface Rolling {
  speedMs: number;
  freeRpm: number;
  engine: { rpm: number };
  gearbox: { rpmFromSpeed(kmh: number, gear: number): number };
}

/** The car's simulation, running: rolling at `kmh` in the gear that suits it, or idling at rest in neutral. */
export function runningSim(cfg: ReturnType<typeof loadConfig>, seed: number, kmh: number): Simulation {
  const sim = new Simulation(cfg, seeded(seed));
  sim.model = roadModel(cfg);
  // started and settled at its idle by the simulation's own clock, so every frame rate begins the same
  sim.toggleIgnition();
  for (let i = 0; i < 3 / STEP; i++) sim.step(STEP);
  if (sim.state.ignition !== "running") throw new Error(`${cfg.id} did not start`);
  if (kmh > 0) {
    const inside = sim as unknown as Rolling;
    let gear = 1;
    while (gear < cfg.gearbox.ratios.length && inside.gearbox.rpmFromSpeed(kmh, gear) > cfg.engine.redlineRpm * 0.7) gear++;
    inside.speedMs = kmh / 3.6;
    inside.freeRpm = inside.engine.rpm = sim.state.rpm = inside.gearbox.rpmFromSpeed(kmh, gear);
    sim.state.gear = gear;
    sim.state.speedKmh = kmh;
  }
  return sim;
}

/**
 * One car on the real road at a fixed frame rate: the real simulation, scene, ground, rails and
 * progress, with only the drawing left out. `frame` does what the cruise screen does each
 * frame, in the same order.
 */
export function driveRig({ car: id, seed, hz, startS, settings, lane = LANE_OFFSET, turned = 0, kmh = 0, holdKmh = 100 }: RigOptions) {
  if (hz % TICKS_PER_S !== 0) throw new Error(`${hz} Hz has no frame every 1/${TICKS_PER_S} s`);
  if (startS + ROUTE_M > ROAD_M) throw new Error(`start before ${ROAD_M - ROUTE_M} m`);
  const cfg = loadConfig(id);
  const s: Settings = { ...DEFAULTS, hour: 12, cycle: false, weather: "clear", ...settings };
  const land = landOf(seed);
  const laid = land.road.samples;
  const car = carOf(cfg);
  car.root.position.x = -car.length / 2;
  const carRoot = new Group();
  carRoot.add(car.root);
  const start = land.road.at(startS);
  const [rx, rz] = rightOf(start.heading);
  const light = { night: 0, wet: 0, elevation: 45 };
  const off = () => {};

  const { scene, state } = sceneStub({
    land, car, carRoot, seed, lane,
    wheelSpots: wheelSpots(car.wheels, car.length), contacts: wheelContacts(car.wheels.length),
    s: startS, fx: start.x + rx * lane, fz: start.z + rz * lane, yaw: start.heading + turned,
    probe: new GroundProbe(land),
    chassis: chassisOf(cfg, car.length),
    formula: cfg.ui.silhouette === "formula",
    progress: new Progress(land.road, startS),
    world: {
      barriers: new Barriers(land), cameraFade: new CameraFade(),
      setSeason: off, setLight: off, setSnow: off, warmUp: off, update: off, animate: off,
    },
    atmo: {
      light, hemi: { color: new Color() }, follow: off,
      set: (_hour: number, _weather: string, _scene: unknown, _season: string, now: Forecast) => { light.wet = now.wet; },
    },
    renderer: { shadowMap: { needsUpdate: false }, render: off, getPixelRatio: () => 1, info: { programs: [] } },
    composer: { render: off, renderTarget1: { depthBuffer: true }, renderTarget2: { depthBuffer: true } },
    reflections: { setLight: off },
    speedBlur: { uniforms: { amount: { value: 0 } } },
    bloom: { strength: 0, enabled: false }, bloomAllowed: false,
    updateLights: off, updateNightAtmosphere: off, updateRain: off, placeCamera: off, kickUp: off, layRubber: off,
  });
  const look: Look = { hour: s.hour, hourCycle: s.cycle, weather: s.weather, camera: s.camera, season: s.season, seasonCycle: s.seasonCycle, headlights: s.headlights, beam: s.beam };
  scene.warmUp(look);

  const sim = runningSim(cfg, seed, kmh);
  if (kmh > 0) state.prevV = kmh / 3.6;

  const hold = new SpeedHold();
  const dtS = 1 / hz;
  let driveTime = 10;
  let lastShift = 0;
  let filteredSteer = 0;

  /** One frame of the cruise screen's loop (components/cruise/CruiseView.tsx), in its order. Returns any knock taken. */
  function frame(controls: Controls): ReturnType<CruiseScene["takeImpact"]> {
    const dt = scene.simulationDelta(dtS);
    driveTime += dt;
    sim.input.throttle = controls.throttle ?? 0;
    sim.input.brake = controls.brake ?? 0;
    sim.input.handbrake = controls.handbrake ?? false;
    const running = sim.state.ignition === "running";
    if (s.autopilot && running) {
      const target = safeSpeedKmh(scene.bendAhead(260), holdKmh);
      const c = hold.update(sim.state.speedKmh, target, dt);
      sim.input.throttle = c.throttle;
      sim.input.brake = c.brake;
    }
    if (s.autopilot || s.gears === "auto") lastShift = autoShift(sim, cfg, sim.input.throttle, driveTime, lastShift, scene.lateralAccel);
    scene.syncAutoSteer(s.autopilot, running);
    const under = scene.surface;
    const aids = s.aidsAsBuilt ? scene.carAids : s.aids;
    scene.aids = aids;
    sim.input.tc = aids.tc;
    sim.input.abs = aids.abs;
    sim.input.grade = scene.grade;
    sim.input.traction = scene.traction;
    sim.input.brakeGrip = scene.brakeGrip;
    sim.canStall = s.gears === "manual" && !s.autopilot;
    const soft = under.blocked ? 1.2 : under.depth > 0 ? 0.35 : under.offRoad ? 0.07 : 0;
    const mass = sim.model?.massKg ?? cfg.dynamics.massKg;
    sim.input.resist = soft * 9.81 * mass * Math.min(1, sim.state.speedKmh / 15 + (under.blocked ? 1 : 0)) + scene.scrub;
    if (scene.escActive) sim.input.throttle *= 0.4;
    sim.advance(dt);
    filteredSteer = filterSteering(filteredSteer, controls.steer ?? 0, sim.state.speedKmh / 3.6, dt);
    const reverse = sim.state.gear === -1;
    scene.frame(dt, {
      speedKmh: sim.state.speedKmh, reverse,
      throttle: sim.input.throttle, brake: sim.input.brake, wheelspin: sim.state.wheelspin ?? 0,
      locked: Boolean(sim.state.locked), handbrake: sim.input.handbrake, steer: filteredSteer,
      ignition: sim.state.ignition === "running", shiftImpulse: sim.state.shiftImpulse,
    }, look);
    const hit = scene.takeImpact();
    if (hit) sim.bump(hit.share);
    if (land.road.samples !== laid) throw new Error("the drive laid more road: raise ROAD_M");
    return hit;
  }

  /**
   * Drives for `ticks` sixths of a second. `script` is asked for the controls once a tick and they
   * hold until the next; `watch` sees the car after every frame, with the frames done so far.
   */
  function run(ticks: number, script: (tick: number) => Controls, watch?: (frames: number, hit: ReturnType<typeof frame>) => void): void {
    const perTick = hz / TICKS_PER_S;
    let frames = 0;
    for (let tick = 0; tick < ticks; tick++) {
      const controls = script(tick);
      if (controls.reverse) sim.reverse();
      for (let i = 0; i < perTick; i++) {
        const hit = frame(controls);
        watch?.(++frames, hit);
      }
    }
  }

  return { scene, state, sim, land, frame, run };
}

export type DriveRig = ReturnType<typeof driveRig>;
