import type { Landmark } from "../../lib/cruise/landmarks";
import type { FrameTimings } from "./frameTimings";
import { drawMinimap, minimapScratch } from "./minimap";
import type { RoadWarning } from "./scene";

/** How long speed, gear and RPM stay at full strength after the last sign the car is being driven. */
export const CLUSTER_HOLD_MS = 3500;
/** A slide, an impact or the limiter keeps them bright a little longer than plain input does. */
export const CLUSTER_WARNING_HOLD_MS = 2500;

export interface ClusterSample {
  running: boolean;
  throttle: number;
  brake: number;
  speedKmh: number;
  rpm: number;
  limiterRpm: number;
  slide: number;
  wheelspin: number;
  locked: boolean;
  stability: boolean;
}

/** Keyboard, touch, controller and autopilot all end up as throttle or brake on the sim input. */
export function clusterInputHeld(s: ClusterSample): boolean {
  return Math.abs(s.speedKmh) > 3 || (s.running && (s.throttle > 0.05 || s.brake > 0.05));
}

export function clusterWarning(s: ClusterSample): boolean {
  return s.running && (s.locked || s.stability || s.slide > 0.35 || s.wheelspin > 0.2 ||
    (s.limiterRpm > 0 && s.rpm >= s.limiterRpm * 0.97));
}

/** The moment up to which the cluster stays at full strength; an impact or limiter event passes `forced`. */
export function clusterHoldUntil(now: number, until: number, s: ClusterSample, forced = false): number {
  if (forced || clusterWarning(s)) return Math.max(until, now + CLUSTER_WARNING_HOLD_MS);
  if (clusterInputHeld(s)) return Math.max(until, now + CLUSTER_HOLD_MS);
  return until;
}

/** The cluster may dim with the rest of the HUD only once nothing has asked for it. */
export function clusterIdleEligible(now: number, until: number): boolean {
  return now >= until;
}

/** The map is drawn at most this often: about fifteen times a second. */
export const MAP_MS = 66;
/** The grip readout and the dash lights are refreshed at most this often. */
export const GRIP_MS = 120;
/** A dash light stays on this long after its aid last worked, so quick bursts read as one. */
export const LAMP_HOLD_MS = 900;
/** Wheelspin that lights the traction light, and the lower level that keeps it lit. */
const TC_LAMP_ON = 0.04;
const TC_LAMP_OFF = 0.02;

export interface HudElements {
  warning: () => HTMLElement | null;
  map: () => HTMLCanvasElement | null;
  grip: () => HTMLElement | null;
}

/** What the map needs of the cruise scene. */
export interface MapScene {
  readonly paused: boolean;
  readonly s: number;
  readonly journeyOnRoad: boolean;
  readonly timings: Pick<FrameTimings, "start" | "end">;
  readonly journeyScenery: { update(s: number, budgetMs: number): unknown; readonly landmarks: readonly Landmark[] };
  route(): Parameters<typeof drawMinimap>[1];
}

export interface MapOptions {
  accent: string;
  reverse: boolean;
  /** Where along the road the car was a frame ago, m. */
  previousS: number;
}

/** Read only when the readout is due, so its fields can be getters that work the values out. */
export interface GripSample {
  /** The surface underfoot, and its grip against a road car's on dry tarmac. */
  readonly surface: { name: string; factor: number };
  readonly wheelspin: number;
  readonly slide: number;
  readonly locked: boolean;
  /** ABS is working. */
  readonly abs: boolean;
  /** Traction control is fitted and switched on. */
  readonly tc: boolean;
  /** Stability control is working. */
  readonly stability: boolean;
}

/**
 * The parts of the HUD written straight from the frame loop rather than through React. The last
 * text shown is kept on the element itself, so one that has been replaced is filled in again.
 */
export class HudWriter {
  private lastMap = 0;
  private lastGrip = 0;
  private clusterUntil = 0;
  private readonly lampUntil = [0, 0, 0];
  private readonly scratch = minimapScratch();

  constructor(private readonly elements: HudElements) {}

  /** A new road shows its map and grip on its first frame; the cluster's hold carries over. */
  restart(): void {
    this.lastMap = 0;
    this.lastGrip = 0;
    this.lampUntil.fill(0);
  }

  /** Heading back down the road, or up to where it's closed: tells them to turn round. */
  warning(kind: RoadWarning): void {
    const el = this.elements.warning();
    const shown = kind ?? "";
    if (!el || el.dataset.kind === shown) return;
    el.dataset.kind = shown;
    el.lastElementChild!.textContent = kind === "closed" ? "Road closed behind you. Turn around" : kind === "wrong-way" ? "Wrong way. Turn around" : "";
  }

  map(now: number, scene: MapScene, options: MapOptions): void {
    const canvas = this.elements.map();
    if (!canvas || now - this.lastMap <= MAP_MS) return;
    this.lastMap = now;
    const landmarkAt = scene.timings.start();
    scene.journeyScenery.update(scene.s, 0.5);
    scene.timings.end("landmarks", landmarkAt);
    const forward = !scene.paused && !options.reverse && scene.journeyOnRoad && scene.s > options.previousS;
    drawMinimap(canvas, scene.route(), options.accent, scene.journeyScenery.landmarks, forward, this.scratch);
  }

  /** Whether the gauges are at full strength. While paused there is no sample, and the hold just runs out. */
  cluster(now: number, sample: ClusterSample | null, forced: boolean): boolean {
    if (sample) this.clusterUntil = clusterHoldUntil(now, this.clusterUntil, sample, forced);
    return !clusterIdleEligible(now, this.clusterUntil);
  }

  /** What's underfoot, how grippy it is for this car, any wheelspin or slide, and the dash lights. */
  grip(now: number, sample: GripSample): void {
    const el = this.elements.grip();
    if (!el || now - this.lastGrip <= GRIP_MS) return;
    this.lastGrip = now;
    const surface = sample.surface;
    const wheelspin = sample.wheelspin;
    const text = `${surface.name} grip ×${surface.factor.toFixed(2)}`;
    if (el.dataset.text !== text) {
      el.dataset.text = text;
      el.firstChild!.textContent = text;
    }
    const warn = sample.locked ? "Wheels locked" : wheelspin > 0.2 ? "Wheelspin" : sample.slide > 0.35 ? "Sliding" : "";
    if (el.dataset.warn !== warn) {
      el.dataset.warn = warn;
      el.children[1].textContent = warn;
    }
    // each light comes on while its aid is working, and stays on between bursts instead of strobing
    const lights = el.lastElementChild!.children;
    const spinning = wheelspin > (this.lampUntil[1] > now ? TC_LAMP_OFF : TC_LAMP_ON);
    this.lamp(0, lights[0], now, sample.abs, true);
    this.lamp(1, lights[1], now, spinning, sample.tc);
    this.lamp(2, lights[2], now, sample.stability, true);
  }

  private lamp(index: number, el: Element, now: number, working: boolean, enabled: boolean): void {
    if (!enabled) this.lampUntil[index] = 0;
    else if (working) this.lampUntil[index] = now + LAMP_HOLD_MS;
    light(el, this.lampUntil[index] > now);
  }
}

function light(el: Element, lit: boolean): void {
  if (el.classList.contains("lit") !== lit) el.classList.toggle("lit", lit);
}
