import type { AudioEngine } from "../../lib/audio/AudioEngine";
import { loadTiles } from "../../lib/cruise/tileCache";
import type { VehicleConfig } from "../../lib/vehicles/types";
import type { Ambience } from "./ambience";
import { hasAuthoredModel, loadCarModel } from "./carGltf";
import { createLoadTracker, createLoadWatch, type LoadFailure, type LoadParts, type LoadView } from "./loadProgress";
import type { CruiseScene, Look } from "./scene";
import { RANGES, World, type TileData } from "./world";

/** Building the road at the start: this long a frame, so the loading screen never freezes. */
const WARM_SLICE_MS = 12;
/** The loading screen waits this long at most for the model and sounds (they swap in when they land). */
const LOAD_WAIT_MS = 12000;
/** Longest the loading screen waits on the engine sounds to decode (they still play once they do). */
const AUDIO_WAIT_MS = 4000;

/** The parts of the scene a load works on. */
export type LoadScene = Pick<CruiseScene, "timings" | "placeNow" | "primeTiles" | "warmStep" | "prepareLighting" | "precompile" | "setCarModel"> & {
  readonly renderer: { getContext(): { isContextLost(): boolean } };
};

export interface LoadOptions {
  /** Already set up and standing where the drive begins: the road is loaded around that place. */
  scene: LoadScene;
  audio: Pick<AudioEngine, "prepare" | "download" | "whenReady">;
  ambience: Pick<Ambience, "prepare">;
  vehicle: VehicleConfig;
  seed: number;
  /** The look and view distance chosen right now (they can change while the road is being laid). */
  current: () => { look: Look; range: keyof typeof RANGES };
  /** What the loading screen should show, whenever that changes. */
  onView: (view: LoadView) => void;
  /** The wait has turned slow, or is moving again. */
  onSlow: (slow: boolean) => void;
  /** The start was given up. Called at most once, and nothing else is called after it. */
  onFail: (kind: LoadFailure) => void;
  /** Everything is prepared: start drawing frames, and call `presented` on the first one shown. */
  onReady: () => void;
}

export interface LoadHandle {
  /** True once this start has been given up. */
  readonly failed: boolean;
  /** The first frame has been drawn: the load is over. */
  presented(): void;
  /** Something moved that the load can't see for itself: a frame drawn, but not yet a driving one. */
  progress(): void;
  /** Time while the page is hidden never counts against the load. */
  setHidden(hidden: boolean): void;
  /** The attempt was replaced or left. A model that lands after this is disposed. */
  cancel(): void;
}

/**
 * One attempt at starting the cruise: the car's model and sounds download while the map kept from
 * earlier visits is loaded and the rest of the road is built a slice a frame, then the lighting,
 * audio and shaders are prepared. It ends in exactly one way: the first drawn frame, a failure, or
 * being replaced or left.
 */
export function startLoad(options: LoadOptions): LoadHandle {
  const { scene, audio, ambience, vehicle, seed, current, onView } = options;
  let cancelled = false;
  let failed = false;
  let ready = false;
  let warm = 0;
  let modelWanted = true;
  const watch = createLoadWatch({
    isLost: () => scene.renderer.getContext().isContextLost(),
    hidden: Boolean(document.hidden),
    onSlow: options.onSlow,
    onFail: (kind) => {
      failed = true;
      cancelled = true;
      modelWanted = false;
      cancelAnimationFrame(warm);
      console.warn(`Cruise start given up (${kind})`);
      options.onFail(kind);
    },
  });
  // what the loading screen waits for: the road, the car's own model and its engine sounds
  const parts: Required<LoadParts> = { road: 0, model: hasAuthoredModel(vehicle) ? 0 : 1, sound: 0, lighting: 0, audio: 0, compiled: 0, presented: 0, preparing: false };
  const onModelBytes = (share: number) => {
    if (parts.model < 1) parts.model = Math.min(0.99, share);
  };
  void loadCarModel(vehicle, onModelBytes).then((m) => {
    parts.model = 1;
    if (!m) return;
    if (!modelWanted) return m.dispose();
    // (after the loading screen, it swaps in for the built-in body the moment it lands)
    scene.setCarModel(m);
    if (ready) void scene.precompile(false);
  });
  let audioAt = scene.timings.start();
  audio.prepare();
  scene.timings.end("audioGraph", audioAt);
  audioAt = scene.timings.start();
  ambience.prepare();
  scene.timings.end("ambienceGraph", audioAt);
  void audio.download((done, total) => (parts.sound = total ? done / total : 1)).then(() => (parts.sound = 1));

  // load the map kept from earlier visits, then build the rest a slice a frame (behind the
  // loading screen, which keeps moving), wait for the model and sounds, and compile the shaders
  const start = scene.placeNow;
  const loadStart = performance.now();
  let shown = -1;
  let shownStage = "";
  let best = 0;
  const tracker = createLoadTracker();
  const publish = () => {
    const view = tracker.view(parts);
    if (view.share > best) {
      best = view.share;
      watch.progress();
    }
    const pct = Math.floor(view.share * 100);
    if (pct !== shown || view.stage !== shownStage) {
      shown = pct;
      shownStage = view.stage;
      onView(view);
    }
  };
  // each step waits as long as it healthily takes; a lost context, a failure or a long silence
  // ends the attempt instead of letting a half-prepared road start
  const reveal = async () => {
    parts.preparing = true;
    publish();
    if (!(await watch.wait(scene.prepareLighting())) || cancelled) return;
    parts.lighting = 1;
    publish();
    if (!(await watch.wait(audio.whenReady(AUDIO_WAIT_MS))) || cancelled) return;
    parts.audio = 1;
    publish();
    if (!(await watch.wait(scene.precompile())) || cancelled) return;
    parts.compiled = 1;
    publish();
    ready = true;
    // loading stays up (and the engine stays blocked) until the first frame has been drawn
    options.onReady();
  };
  void watch.wait(loadTiles<TileData>(seed, World.keysAround(start.x, start.z, RANGES[current().range].ring)).then((tiles) => {
    if (cancelled) return;
    scene.primeTiles(tiles);
    let left = -1;
    let total = 1;
    const step = () => {
      if (cancelled) return;
      if (left !== 0) {
        const first = left < 0;
        const before = left;
        try {
          left = scene.warmStep(current().look, WARM_SLICE_MS, first);
        } catch (err) {
          console.error(err);
          watch.fail("rejected");
          return;
        }
        if (first) total = left + 1;
        if (first || left < before) watch.progress();
        parts.road = 1 - left / total;
      }
      publish();
      const waited = performance.now() - loadStart > LOAD_WAIT_MS;
      if (left === 0 && ((parts.model === 1 && parts.sound === 1) || waited)) {
        void reveal();
        return;
      }
      warm = requestAnimationFrame(step);
    };
    warm = requestAnimationFrame(step);
  }));

  return {
    get failed() { return failed; },
    presented() {
      if (cancelled) return;
      parts.presented = 1;
      publish();
      watch.finish();
    },
    progress: () => watch.progress(),
    setHidden: (hidden) => watch.setHidden(hidden),
    cancel() {
      watch.cancel();
      modelWanted = false;
      cancelled = true;
      cancelAnimationFrame(warm);
    },
  };
}
