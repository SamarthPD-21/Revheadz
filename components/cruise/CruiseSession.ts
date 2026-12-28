import type { AudioEngine } from "../../lib/audio/AudioEngine";
import { enclosureReverb } from "../../lib/audio/spatial";
import { BENCH_DT, benchReport, type BenchRoute } from "../../lib/cruise/benchmark";
import { LANE_OFFSET } from "../../lib/cruise/road";
import type { Impact } from "../../lib/cruise/carBody";
import { DriveStep, type DriveControls } from "../../lib/cruise/driveStep";
import { FrameGate } from "../../lib/cruise/frameGate";
import { HOURS_PER_S } from "../../lib/cruise/hourTransition";
import { saveJourney, type Drive as JourneyDrive } from "../../lib/cruise/journey";
import { JourneyTracker, type JourneyFrame } from "../../lib/cruise/journeyTracker";
import { JourneyAnnouncements } from "../../lib/cruise/landmarks";
import type { InputManager } from "../../lib/input/InputManager";
import type { Simulation } from "../../lib/sim/Simulation";
import type { Ambience, TyreSound } from "./ambience";
import { DriveSaver, loadWorld, type DriveSaverOptions } from "./driveSaver";
import type { ClusterSample, GripSample, HudWriter, MapOptions } from "./hudWriter";
import { startLoad, type LoadHandle, type LoadOptions } from "./loadSequence";
import { CruiseScene, type Drive, type Look } from "./scene";
import { graphicsOf, presetOf, type Settings } from "./settings";
import { resolveQuality } from "../../lib/cruise/graphicsQuality";

/** Allows the 220 ms overlay fade to finish before the startup handoff. */
export const OVERLAY_SETTLE_MS = 240;
/** The slow-moving numbers on screen are handed over, and the controller rumbles, at most this often. */
const NUMBERS_MS = 400;
const RUMBLE_MS = 500;
const RUMBLE = { duration: 90, startDelay: 0, weakMagnitude: 0.18, strongMagnitude: 0.08 };

/** The parts of a car's rig a drive uses. The rig outlives the session, which never disposes it. */
export interface SessionRig {
  sim: Simulation;
  audio: LoadOptions["audio"] & Pick<AudioEngine, "update" | "setEnclosure">;
  ambience: LoadOptions["ambience"] & Pick<Ambience, "update" | "impact">;
  input: Pick<InputManager, "apply">;
  /** The ignition button. */
  press: () => void;
}

/** What the screen shows of the drive, a few times a second. */
export type SlowNumbers = ReturnType<RoadRun["numbers"]>;

export interface CruiseSessionOptions extends Pick<LoadOptions, "vehicle" | "seed" | "onSlow" | "onFail">, Pick<DriveSaverOptions, "journey" | "onSaved"> {
  rig: SessionRig;
  maxKmh: number;
  /** A fixed route for repeatable measurements, or null for an ordinary drive. */
  bench: BenchRoute | null;
  settings: Settings;
  canvas: HTMLCanvasElement;
  toast: HTMLElement | null;
  announcement: HTMLElement | null;
  /** Carried from one road to the next, so the gauges' hold is too. Only the session writes to it. */
  hud: HudWriter;
  /** The time of day, and the autopilot's set speed, km/h: both carry over from one road to the next. */
  hour: { current: number };
  setKmh: { current: number };
  /** Asked on every refresh, drawn or not: reads the controller, and returns it while it is in use. */
  readPad: (now: number) => Gamepad | null;
  /** Where the wheel is wanted, -1 to 1. */
  readSteer: () => number;
  /** The controller's camera stick, while it is in use. */
  padLook: () => { readonly lookX: number; readonly lookY: number } | null;
  /** The colour of the road on the map. */
  accent: () => string;
  hudHidden: () => boolean;
  onLoad: LoadOptions["onView"];
  /** The first driving frame has been drawn. */
  onReady: () => void;
  onNumbers: (numbers: SlowNumbers) => void;
  /** Whether the gauges are at full strength: on the first frame, then whenever it changes. */
  onClusterLive: (live: boolean) => void;
  /** The drive now being counted. */
  onDrive: (drive: JourneyDrive) => void;
  /** After the engine has run for a frame. */
  onDriven: (settings: Settings) => void;
  /** The drive is ending: these are the settings, with the hour it got to. */
  keepSettings: (settings: Settings) => void;
}

/**
 * One drive down one road in one car, from the loading screen to leaving. `end` gives back
 * everything it took, whatever stage it had reached; a session is never started again.
 */
export class CruiseSession {
  private run: RoadRun | null = null;
  private began = false;
  private failTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly options: CruiseSessionOptions) {}

  /** The scene, from `start` to `end`. Null where there are no 3D graphics. */
  get scene(): CruiseScene | null { return this.run?.scene ?? null; }

  start(): void {
    if (this.began) return;
    this.began = true;
    const { canvas, vehicle, seed, onFail } = this.options;
    let scene: CruiseScene;
    try {
      scene = new CruiseScene(canvas, vehicle, seed);
    } catch (err) {
      // no WebGL (switched off, or a very old device): say so instead of a black screen
      console.error(err);
      this.failTimer = setTimeout(() => onFail("unsupported"), 0);
      return;
    }
    this.run = new RoadRun(this.options, scene, this.options.settings);
  }

  setPaused(paused: boolean, reducedMotion = false): void { this.scene?.setPaused(paused, reducedMotion); }

  /** Changed settings: the graphics at once, the rest from the next frame. */
  apply(settings: Settings): void { this.run?.apply(settings); }

  /** Puts the car back on the road. False when there is no road yet, or any more. */
  recover(): boolean {
    this.scene?.resetToRoad();
    return this.scene !== null;
  }

  /** The engine hit its limiter: the gauges come up to full strength. */
  limiter(): void { if (this.run) this.run.limiterHit = true; }
  save(): void { this.run?.saver.save(); }

  end(): void {
    this.began = true;
    clearTimeout(this.failTimer);
    this.run?.end();
    this.run = null;
  }
}

/** A session's road once there is a scene to draw it with: loading it, then driving it every frame. */
class RoadRun {
  readonly saver: DriveSaver;
  private readonly announcements: JourneyAnnouncements;
  private readonly tracker: JourneyTracker;
  private readonly loader: LoadHandle;
  private readonly driveStep: DriveStep;
  private readonly gate = new FrameGate();
  private readonly resizes = new ResizeObserver(() => this.resize());
  private readonly releaseCamera: () => void;

  limiterHit = false;
  private raf = 0;
  private ready = false;
  private presented = false;
  /** Announcements wait until the loading screen has faded. */
  private presentationAt = Infinity;
  private last = 0;
  private lastNumbers = 0;
  private lastRumble = 0;
  private frames = 0;
  private fpsAt = performance.now();
  private tripS = 0;
  private clusterLive: boolean | null = null;

  /** This frame: its steps fill it in as they go, and the map and the journey read it whole. */
  private readonly frame: JourneyFrame & MapOptions = {
    accent: "", now: 0, dt: 0, paused: true, reverse: false, speedKmh: 0, steer: 0, smooth: false, impact: false,
    onRoad: false, previousS: 0, s: 0, landmarks: [], suppressed: false,
  };
  /** The rest of this frame: the time on the clock since the last, which passes even while paused, s. */
  private frameDt = 0;
  private hit: Impact | null = null;
  private readonly controls: DriveControls = { throttle: 0, brake: 0, handbrake: false, steer: 0 };
  private readonly tyreSound: TyreSound = { slide: 0, surface: "road" };
  /** The car for the gauges: read as it is when asked, but for `running`, which is as this frame's engine step left it. */
  private readonly car: ClusterSample & GripSample;

  constructor(private readonly options: CruiseSessionOptions, readonly scene: CruiseScene, private settings: Settings) {
    const { rig, vehicle, seed, maxKmh, bench, journey, canvas, toast, announcement, setKmh } = options;
    const { state, input } = rig.sim;
    const debug = new URLSearchParams(location.search).has("debug");
    scene.timings.enabled = process.env.NODE_ENV !== "production" || debug;
    scene.setGraphics(graphicsOf(settings));
    if (scene.timings.enabled) this.exposeMeasurements(debug);
    this.resize();
    this.resizes.observe(canvas);

    const aids = () => (this.settings.aidsAsBuilt ? scene.carAids : this.settings.aids);
    this.car = {
      running: false, limiterRpm: vehicle.engine.limiterRpm,
      get throttle() { return input.throttle; }, get brake() { return input.brake; },
      get speedKmh() { return state.speedKmh; }, get rpm() { return state.rpm; },
      get surface() { return scene.gripInfo; },
      get slide() { return scene.surface.slide; },
      get wheelspin() { return state.wheelspin ?? 0; },
      get locked() { return Boolean(state.locked); }, get abs() { return Boolean(state.abs); },
      get tc() { return aids().tc; },
      get stability() { return scene.escActive; },
    };
    options.hud.restart();

    // back where you left off, on the same road
    const was = bench ? null : loadWorld();
    if (bench) setKmh.current = bench.kmh;
    if (bench?.startS !== undefined) scene.restore({ x: 0, z: 0, yaw: 0, s: bench.startS, lane: LANE_OFFSET });
    if (was && was.seed === seed) {
      scene.restore(was.place);
      scene.trip = was.tripM;
      this.tripS = was.tripS;
    }
    this.announcements = new JourneyAnnouncements((text) => {
      if (text !== null && toast) toast.textContent = text;
      toast?.toggleAttribute("data-visible", text !== null);
      if (announcement) announcement.textContent = text ?? "";
    });
    this.tracker = new JourneyTracker({
      journey, carId: vehicle.id, carName: vehicle.name, announcements: this.announcements,
      bendAhead: (ahead) => scene.bendAhead(ahead), timings: scene.timings,
    });
    options.onDrive(this.tracker.drive);
    // (the scene is back where you left off by now: the load fetches the road around that place)
    this.loader = startLoad({
      scene, audio: rig.audio, ambience: rig.ambience, vehicle, seed,
      current: () => ({ look: this.look(), range: this.settings.distance }),
      onView: options.onLoad,
      onSlow: options.onSlow,
      onFail: (kind) => {
        cancelAnimationFrame(this.raf);
        options.onSlow(false);
        options.onFail(kind);
      },
      onReady: () => {
        this.ready = true;
        this.last = performance.now();
        this.raf = requestAnimationFrame(this.tick);
      },
    });
    this.saver = new DriveSaver({
      scene, seed, bench: Boolean(bench), journey, drive: this.tracker.drive, onSaved: options.onSaved,
      tripSeconds: () => this.tripS, failed: () => this.loader.failed, now: performance.now(),
    });
    this.driveStep = new DriveStep(rig.sim, vehicle, scene, { setKmh: setKmh.current, maxKmh, clockS: performance.now() / 1000 });
    this.releaseCamera = dragCamera(canvas, scene);
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("pagehide", this.onLeave);
  }

  apply(settings: Settings): void {
    this.settings = settings;
    this.scene.setGraphics(graphicsOf(settings));
  }

  end(): void {
    const { scene, loader, options, options: { toast, announcement } } = this;
    loader.cancel();
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("pagehide", this.onLeave);
    this.onLeave();
    cancelAnimationFrame(this.raf);
    options.setKmh.current = this.driveStep.setKmh;
    toast?.removeAttribute("data-visible");
    toast?.removeAttribute("data-suppressed");
    if (announcement) announcement.textContent = "";
    this.resizes.disconnect();
    this.releaseCamera();
    options.keepSettings({ ...this.settings, hour: options.hour.current });
    scene.dispose();
    // a given-up start lets its graphics context go now, rather than whenever the old canvas is collected
    if (loader.failed) try { scene.renderer.forceContextLoss(); } catch {}
  }

  private readonly tick = (now: number): void => {
    this.raf = requestAnimationFrame(this.tick);
    const pad = this.options.readPad(now);
    if (!this.takeTime(now)) return;
    this.runCar();
    this.turnCamera();
    this.drawRoad();
    this.finishLoading();
    this.startBenchEngine();
    this.updateMap();
    this.feelImpact();
    this.updateCluster();
    this.rumble(pad);
    this.holdAnnouncements();
    this.followJourney();
    this.options.hud.grip(now, this.car);
    this.showNumbers();
    this.saver.tick(now);
  };

  /** False when this refresh is skipped: on a screen faster than the chosen frame rate, some are. */
  private takeTime(now: number): boolean {
    const { scene, gate, frame } = this;
    const cap = this.settings.fps === "max" ? 0 : Number(this.settings.fps);
    if (!gate.tick(now, cap)) return false;
    scene.pace(now - this.last, gate.targetMs(cap));
    // clamped at 0: a frame's timestamp can be a little before the performance.now() it started from
    this.frameDt = Math.max(0, (now - this.last) / 1000);
    frame.now = now;
    frame.paused = scene.paused;
    frame.dt = this.options.bench ? (scene.paused ? 0 : BENCH_DT) : scene.simulationDelta(this.frameDt);
    this.last = now;
    this.frames++;
    scene.timings.tick(now);
    return true;
  }

  /** The engine, the distance it covers, the time of day and the sounds. Nothing moves while paused. */
  private runCar(): void {
    const { scene, frame, controls, settings, options } = this;
    const { sim, audio, input } = options.rig;
    const simAt = scene.timings.start();
    if (!frame.paused) {
      input.apply(controls, frame.now);
      controls.steer = options.readSteer();
      this.driveStep.before(frame.dt, controls, settings);
      if (sim.state.speedKmh > 1) this.tripS += frame.dt;
      this.tracker.advance(sim.state.speedKmh, frame.dt);
      audio.update(sim.state);
      if (settings.cycle) options.hour.current = (options.hour.current + frame.dt * HOURS_PER_S) % 24;
      this.soundRoad();
      options.onDriven(settings);
    }
    scene.timings.end("sim", simAt);
    this.car.running = sim.state.ignition === "running";
    frame.reverse = sim.state.gear === -1;
  }

  private soundRoad(): void {
    const { scene, tyreSound } = this;
    const { sim: { state }, audio, ambience } = this.options.rig;
    const { surface: under, soundPlace: place, roadFeedback: feedback, weather } = scene;
    audio.setEnclosure(enclosureReverb(place.overhead, place.wall));
    tyreSound.slide = Math.max(under.slide, Math.max(0, (state.wheelspin ?? 0) - 0.2), state.locked ? 0.8 : 0);
    const material = under.material;
    tyreSound.surface = under.depth > 0.05 ? "water" : under.offRoad || material?.id === 5 ? "loose" : "road";
    tyreSound.material = material?.id ?? 0;
    tyreSound.surfaceGain = under.gain ?? 1;
    tyreSound.surfaceHz = under.hz ?? (under.depth > 0.05 ? 1500 : 520);
    tyreSound.surfaceAttack = under.attack ?? 0.12;
    tyreSound.roadSurface = feedback.surface;
    tyreSound.rumble = feedback.rumble;
    tyreSound.joint = feedback.joint;
    ambience.update(state.speedKmh, weather.rain, tyreSound, weather.wet, weather.snow ?? 0, this.settings.camera === "hood", place.passing);
  }

  private turnCamera(): void {
    const { paused, dt } = this.frame;
    const stick = paused ? null : this.options.padLook();
    if (stick && (stick.lookX || stick.lookY)) this.scene.nudgeOrbit(stick.lookX * dt * 240, stick.lookY * dt * 180);
  }

  /** Moves the car and draws it, or while paused draws it where it stands. */
  private drawRoad(): void {
    const { scene, frame } = this;
    const { state, input } = this.options.rig.sim;
    frame.previousS = scene.s;
    const drive: Drive = {
      speedKmh: state.speedKmh, reverse: frame.reverse, throttle: input.throttle, brake: input.brake, wheelspin: state.wheelspin ?? 0,
      locked: Boolean(state.locked), handbrake: input.handbrake, steer: this.driveStep.steer, ignition: this.car.running, shiftImpulse: state.shiftImpulse, gear: state.gear,
    };
    const look = this.look(this.settings.cycle);
    if (frame.paused) return scene.drawPaused(this.frameDt, drive, look);
    const stepDt = scene.beginFrame(frame.dt, look);
    scene.stepCar(stepDt, drive);
    scene.draw(stepDt, drive, look);
  }

  /** Loading is over once a driving frame has been drawn by a graphics context that still works. */
  private finishLoading(): void {
    const { scene, loader, options, frame } = this;
    if (this.presented || scene.renderer.getContext().isContextLost()) return;
    loader.progress();
    if (frame.paused) return;
    this.presented = true;
    loader.presented();
    options.onReady();
    this.presentationAt = frame.now + OVERLAY_SETTLE_MS;
  }

  /** A moving route starts its own engine. The press is ignored while the loading screen is up, so it repeats. */
  private startBenchEngine(): void {
    const { bench, rig } = this.options;
    if (bench && bench.kmh > 0 && this.presented && rig.sim.state.ignition === "off") rig.press();
  }

  private updateMap(): void {
    const { scene, frame, options } = this;
    if (!frame.paused && !frame.reverse && scene.s + 100 < frame.previousS) this.announcements.reset();
    options.hud.warning(scene.warning);
    frame.accent = options.accent();
    options.hud.map(frame.now, scene, frame);
  }

  /** A knock against a guardrail costs the speed it cost, and sounds like it. */
  private feelImpact(): void {
    const hit = this.hit = this.driveStep.impact();
    if (!hit) return;
    this.options.rig.ambience.impact(hit.strength);
    if (hit.strength > 4) navigator.vibrate?.(Math.min(120, hit.strength * 8));
  }

  private updateCluster(): void {
    const { car, frame, options } = this;
    const live = options.hud.cluster(frame.now, frame.paused ? null : car, Boolean(this.hit) || this.limiterHit);
    if (!frame.paused) this.limiterHit = false;
    if (live !== this.clusterLive) options.onClusterLive(this.clusterLive = live);
  }

  private rumble(pad: Gamepad | null): void {
    const { scene, hit, frame } = this;
    if (!pad || frame.paused || !this.settings.controllerRumble || frame.now - this.lastRumble <= RUMBLE_MS) return;
    if (!(hit && hit.strength > 4) && !(scene.rumbleSurface && this.options.rig.sim.state.speedKmh > 20)) return;
    this.lastRumble = frame.now;
    try { void pad.vibrationActuator?.playEffect("dual-rumble", RUMBLE).catch(() => undefined); } catch {}
  }

  private holdAnnouncements(): void {
    const { frame, options } = this;
    const suppress = frame.paused || Boolean(this.scene.warning) || !this.car.running || frame.now < this.presentationAt || options.hudHidden();
    if (suppress !== frame.suppressed) options.toast?.toggleAttribute("data-suppressed", suppress);
    frame.suppressed = suppress;
  }

  private followJourney(): void {
    const { scene, frame, options } = this;
    const { state } = options.rig.sim;
    frame.speedKmh = state.speedKmh;
    frame.steer = this.driveStep.steer;
    frame.smooth = !this.settings.autopilot && this.car.running && scene.journeySmooth && !state.locked && !scene.warning;
    frame.impact = Boolean(this.hit);
    frame.onRoad = scene.journeyOnRoad;
    frame.s = scene.s;
    frame.landmarks = scene.journeyScenery.landmarks;
    if (this.tracker.step(frame)) saveJourney(undefined, options.journey);
  }

  private showNumbers(): void {
    const { now } = this.frame;
    if (now - this.lastNumbers <= NUMBERS_MS) return;
    this.lastNumbers = now;
    this.options.onNumbers(this.numbers(now));
    this.frames = 0;
    this.fpsAt = now;
  }

  /** `advice` is a comfortable speed for the road ahead, and `setKmh` the one the autopilot holds; the odometer is this car's journey. */
  numbers(now: number) {
    const { scene, tracker, options } = this;
    return {
      flow: tracker.flow.value, hour: options.hour.current, night: scene.night >= 0.5, weather: scene.weather.label,
      tripM: scene.trip, tripS: this.tripS, odometerKm: options.journey.cars[options.vehicle.id],
      advice: Math.round(tracker.advice / 5) * 5, setKmh: Math.round(this.driveStep.setKmh),
      fps: Math.round((this.frames * 1000) / Math.max(1, now - this.fpsAt)), screenFps: Math.round(1000 / this.gate.screenMs),
      renderScale: scene.renderScale,
    };
  }

  private look(hourCycle?: boolean): Look {
    const { weather, camera, season, seasonCycle, headlights, beam } = this.settings;
    return { hour: this.options.hour.current, hourCycle, weather, camera, season, seasonCycle, headlights, beam };
  }

  /** Dense screens keep a modest pixel budget for the road (phones up to two, so it stays sharp); the HUD is drawn at native resolution. */
  private resize(): void {
    const { canvas } = this.options;
    const most = window.matchMedia("(pointer: coarse)").matches ? 2 : 1.25;
    this.scene.resize(canvas.clientWidth || 1, canvas.clientHeight || 1, Math.min(window.devicePixelRatio || 1, most));
  }

  private readonly onVisibility = (): void => {
    this.loader.setHidden(Boolean(document.hidden));
    if (document.hidden) this.saver.hidden();
  };

  private readonly onLeave = (): void => this.saver.end({ ready: this.ready, failed: this.loader.failed });

  private graphicsSummary() {
    const drawn = this.scene.graphics();
    return {
      ...drawn,
      effects: { ...drawn.effects, shadows: this.settings.shadows, clouds: this.settings.clouds },
      preset: presetOf(this.settings),
      quality: resolveQuality(this.settings),
    };
  }

  /** In development, or with ?debug in the address: lets a test drive measure the renderer. */
  private exposeMeasurements(gpu: boolean): void {
    const { scene } = this;
    if (gpu) scene.enableGpuProfiling();
    const report = () => ({
      ...benchReport(scene.timings, scene.gpuTimer),
      gpuMs: scene.gpuTimer?.mean() ?? null, latePrograms: scene.programWatch?.late ?? null, environments: scene.envWatch?.report() ?? null,
      ...scene.counters(),
      graphics: this.graphicsSummary(),
    });
    const reset = () => {
      scene.timings.reset();
      scene.gpuTimer?.reset();
      scene.diagnostics?.reset();
    };
    Object.assign(window, { __cruise: scene, __bench: { reset, report } });
  }
}

/** Dragging on the scene turns the camera round the car. Returns what stops it. */
function dragCamera(canvas: HTMLCanvasElement, scene: Pick<CruiseScene, "paused" | "nudgeOrbit">): () => void {
  let drag: { x: number; y: number; id: number } | null = null;
  const down = (e: PointerEvent) => {
    if (drag || scene.paused || (e.pointerType === "mouse" && e.button !== 0 && e.button !== 2)) return;
    drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
    canvas.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    scene.nudgeOrbit(e.clientX - drag.x, e.clientY - drag.y);
    drag.x = e.clientX;
    drag.y = e.clientY;
  };
  const up = (e: PointerEvent) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    drag = null;
  };
  const held = new AbortController();
  const { signal } = held;
  canvas.addEventListener("contextmenu", (e) => e.preventDefault(), { signal });
  canvas.addEventListener("pointercancel", up, { signal });
  canvas.addEventListener("lostpointercapture", up, { signal });
  canvas.addEventListener("pointerdown", down, { signal });
  window.addEventListener("pointermove", move, { signal });
  window.addEventListener("pointerup", up, { signal });
  return () => held.abort();
}
