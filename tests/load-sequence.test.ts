import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CarModel } from "../components/cruise/carModel";
import { FrameTimings } from "../components/cruise/frameTimings";
import { LOAD_LOST_MS, LOAD_SLOW_MS, LOAD_STALL_MS, type LoadView } from "../components/cruise/loadProgress";
import { startLoad, type LoadScene } from "../components/cruise/loadSequence";
import { vehicles } from "../lib/vehicles";

const net = vi.hoisted(() => ({
  loadCarModel: (() => Promise.resolve(null)) as (cfg: unknown, onBytes: (share: number) => void) => Promise<unknown>,
  loadTiles: (() => Promise.resolve(new Map())) as (seed: number, keys: string[]) => Promise<Map<string, unknown>>,
}));
vi.mock("../components/cruise/carGltf", () => ({
  hasAuthoredModel: () => true,
  loadCarModel: (cfg: unknown, onBytes: (share: number) => void) => net.loadCarModel(cfg, onBytes),
}));
vi.mock("../lib/cruise/tileCache", () => ({
  loadTiles: (seed: number, keys: string[]) => net.loadTiles(seed, keys),
}));

const vehicle = vehicles[0];
const LOOK = { hour: 9, weather: "rain", camera: "chase" } as const;

const page = { hidden: false };
const queue = new Map<number, FrameRequestCallback>();
let frameId = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  page.hidden = false;
  queue.clear();
  vi.stubGlobal("document", page);
  vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => { queue.set(++frameId, draw); return frameId; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => queue.delete(id));
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

/** Runs the one frame that is waiting. */
async function frame() {
  expect(queue.size).toBe(1);
  const [id, draw] = [...queue][0];
  queue.delete(id);
  draw(performance.now());
  await flush();
}

/** One load on a fake scene: every wait is released by hand, and everything it does is written down in order. */
function begin({ road = [2, 0] as (number | Error)[] } = {}) {
  const log: string[] = [];
  const tiles = deferred<Map<string, unknown>>();
  const lighting = deferred<void>();
  const audioReady = deferred<void>();
  const compile = deferred<void>();
  const sounds = deferred<void>();
  const model = deferred<CarModel | null>();
  const car = { dispose: () => { log.push("model disposed"); } } as unknown as CarModel;
  const graphics = { lost: false };
  const views: LoadView[] = [];
  const slow: boolean[] = [];
  const asked = { seed: 0, keys: [] as string[] };
  let bytes!: (share: number) => void;
  let soundBytes: ((done: number, total: number) => void) | undefined;
  let slice = 0;

  net.loadCarModel = (_, onBytes) => { log.push("model"); bytes = onBytes; return model.promise; };
  net.loadTiles = (seed, keys) => { log.push("tiles"); Object.assign(asked, { seed, keys }); return tiles.promise; };
  const scene: LoadScene = {
    renderer: { getContext: () => ({ isContextLost: () => graphics.lost }) },
    timings: new FrameTimings(),
    placeNow: { x: 0, z: 0, yaw: 0, s: 0, lane: 0 },
    primeTiles: () => { log.push("prime"); },
    warmStep: (look, budget, first) => {
      expect(look).toEqual(LOOK);
      log.push(`road ${budget}${first ? " first" : ""}`);
      const left = road[Math.min(slice++, road.length - 1)];
      if (left instanceof Error) throw left;
      return left;
    },
    prepareLighting: () => { log.push("lighting"); return lighting.promise; },
    precompile: (draw = true) => { log.push(draw ? "compile" : "compile late model"); return draw ? compile.promise : Promise.resolve(); },
    setCarModel: (m) => { expect(m).toBe(car); log.push("model in"); },
  };
  const load = startLoad({
    scene,
    audio: {
      prepare: () => { log.push("audio graph"); },
      download: (onProgress) => { log.push("sounds"); soundBytes = onProgress; return sounds.promise; },
      whenReady: (ms) => { log.push(`audio ${ms}`); return audioReady.promise; },
    },
    ambience: { prepare: () => { log.push("ambience graph"); } },
    vehicle,
    seed: 42,
    current: () => ({ look: LOOK, range: "near" }),
    onView: (view) => { views.push(view); },
    onSlow: (on) => { slow.push(on); },
    onFail: (kind) => { log.push(`failed ${kind}`); },
    onReady: () => { log.push("ready"); },
  });
  return {
    load, log, tiles, lighting, audioReady, compile, sounds, model, car, graphics, views, slow, asked,
    bytes: (share: number) => bytes(share),
    soundBytes: (done: number, total: number) => soundBytes?.(done, total),
    share: () => views[views.length - 1]?.share,
    lastStep: () => log[log.length - 1],
  };
}
type Run = ReturnType<typeof begin>;

const STAGES = ["tiles", "road", "lighting", "audio", "compile", "first frame"] as const;
type Stage = (typeof STAGES)[number];

/** Takes a load as far as waiting on `stage`, with the downloads in. */
async function reach(run: Run, stage: Stage, model: CarModel | null = null) {
  const at = STAGES.indexOf(stage);
  run.sounds.resolve();
  run.model.resolve(model);
  await flush();
  if (at >= 1) { run.tiles.resolve(new Map()); await flush(); }
  if (at >= 2) { await frame(); await frame(); }
  if (at >= 3) { run.lighting.resolve(); await flush(); }
  if (at >= 4) { run.audioReady.resolve(); await flush(); }
  if (at >= 5) { run.compile.resolve(); await flush(); }
}

/** Lets the last three waits finish together. */
async function prepare(run: Run) {
  run.lighting.resolve();
  run.audioReady.resolve();
  run.compile.resolve();
  await flush();
}

/** Lets everything still outstanding land long after the attempt ended: none of it may start anything. */
async function expectOver(run: Run) {
  expect(queue.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  const log = [...run.log];
  const views = run.views.length;
  const slow = run.slow.length;
  run.tiles.resolve(new Map());
  run.sounds.resolve();
  await prepare(run);
  await vi.advanceTimersByTimeAsync(LOAD_STALL_MS * 2);
  expect(run.log).toEqual(log);
  expect(run.views).toHaveLength(views);
  expect(run.slow).toHaveLength(slow);
  expect(queue.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
}

describe("a load that goes well", () => {
  it("does each step once, in order, and finishes on the first drawn frame", async () => {
    const run = begin();
    expect(run.log).toEqual(["model", "audio graph", "ambience graph", "sounds", "tiles"]);
    await reach(run, "first frame", run.car);
    expect(run.log).toEqual([
      "model", "audio graph", "ambience graph", "sounds", "tiles", "model in",
      "prime", "road 12 first", "road 12", "lighting", "audio 4000", "compile", "ready",
    ]);
    expect(run.share()).toBeCloseTo(0.97);
    expect(queue.size).toBe(0);

    run.load.presented();
    expect(run.views[run.views.length - 1]).toEqual({ share: 1, stage: "Almost ready" });
    expect(run.load.failed).toBe(false);
    await expectOver(run);
  });

  it("asks for this road's saved tiles around the car, one past the chosen range", () => {
    const run = begin();
    expect(run.asked.seed).toBe(42);
    expect(run.asked.keys).toContain("4,0");
    expect(run.asked.keys).not.toContain("5,0");
    run.load.cancel();
  });

  it("shows the road and the downloads as they come in, and waits for all of them", async () => {
    const run = begin({ road: [3, 2, 1, 0] });
    run.tiles.resolve(new Map());
    await flush();
    await frame();
    expect(run.share()).toBeCloseTo(0.10625); // a quarter of the road
    run.bytes(0.5);
    run.soundBytes(1, 2);
    await frame();
    expect(run.share()).toBeCloseTo(0.425); // half of everything
    await frame();
    await frame();
    await frame();
    expect(run.log.filter(l => l.startsWith("road"))).toHaveLength(4);
    run.sounds.resolve();
    await flush();
    await frame();
    expect(run.log).not.toContain("lighting");
    run.model.resolve(null);
    await flush();
    await frame();
    expect(run.lastStep()).toBe("lighting");
    run.load.cancel();
  });

  it("stays alive for as long as the frames before the first drawn one keep reporting", async () => {
    const run = begin();
    await reach(run, "first frame");
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(LOAD_STALL_MS / 2);
      run.load.progress();
    }
    expect(run.load.failed).toBe(false);
    run.load.presented();
    await expectOver(run);
  });
});

describe("a model slower than the loading screen waits", () => {
  /** The road is laid and the sounds are in; only the model is still coming when the 12 seconds are up. */
  async function waitedOut() {
    const run = begin();
    run.sounds.resolve();
    run.tiles.resolve(new Map());
    await flush();
    await frame();
    await frame();
    await vi.advanceTimersByTimeAsync(11_900);
    await frame();
    expect(run.log).not.toContain("lighting");
    await vi.advanceTimersByTimeAsync(200);
    await frame();
    expect(run.lastStep()).toBe("lighting");
    expect(queue.size).toBe(0);
    return run;
  }

  it("starts without it, then swaps it in and compiles it when it lands", async () => {
    const run = await waitedOut();
    await prepare(run);
    run.load.presented();
    expect(run.lastStep()).toBe("ready");
    run.model.resolve(run.car);
    await flush();
    expect(run.log.slice(-3)).toEqual(["ready", "model in", "compile late model"]);
    await expectOver(run);
  });

  it("leaves its compiling to the load if it lands before that is done", async () => {
    const run = await waitedOut();
    run.model.resolve(run.car);
    await flush();
    expect(run.lastStep()).toBe("model in");
    await prepare(run);
    expect(run.log).not.toContain("compile late model");
    run.load.presented();
    await expectOver(run);
  });

  it("disposes it if the drive was left before it landed", async () => {
    const run = await waitedOut();
    await prepare(run);
    run.load.presented();
    run.load.cancel();
    run.model.resolve(run.car);
    await flush();
    expect(run.lastStep()).toBe("model disposed");
    expect(run.log).not.toContain("model in");
    await expectOver(run);
  });
});

describe("a load that fails", () => {
  it.each([
    { name: "first", road: [new Error("no road")], frames: 1 },
    { name: "second", road: [2, new Error("no road")], frames: 2 },
  ])("gives up when the $name road slice throws, and drops the model", async ({ road, frames }) => {
    const run = begin({ road });
    run.sounds.resolve();
    run.tiles.resolve(new Map());
    await flush();
    for (let i = 0; i < frames; i++) await frame();
    expect(run.lastStep()).toBe("failed rejected");
    expect(run.load.failed).toBe(true);
    run.model.resolve(run.car);
    await flush();
    expect(run.lastStep()).toBe("model disposed");
    await expectOver(run);
  });

  it.each(["tiles", "lighting", "audio", "compile"] as const)("gives up when this step is rejected: %s", async (stage) => {
    const run = begin();
    await reach(run, stage);
    const before = [...run.log];
    ({ tiles: run.tiles, lighting: run.lighting, audio: run.audioReady, compile: run.compile })[stage].reject(new Error("broken"));
    await flush();
    expect(run.log).toEqual([...before, "failed rejected"]);
    await expectOver(run);
  });

  it.each(STAGES)("gives up on a context that stays lost while waiting on: %s", async (stage) => {
    const run = begin();
    await reach(run, stage);
    const before = [...run.log];
    run.graphics.lost = true;
    await vi.advanceTimersByTimeAsync(LOAD_LOST_MS - 500);
    expect(run.load.failed).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(run.load.failed).toBe(true);
    expect(run.log).toEqual([...before, "failed lost"]);
    await expectOver(run);
  });

  it("ends only once: a frame or a cancel afterwards changes nothing", async () => {
    const run = begin();
    await reach(run, "first frame");
    run.graphics.lost = true;
    await vi.advanceTimersByTimeAsync(LOAD_LOST_MS + 500);
    expect(run.lastStep()).toBe("failed lost");
    const views = run.views.length;
    run.load.presented();
    run.load.cancel();
    expect(run.views).toHaveLength(views);
    expect(run.load.failed).toBe(true);
    await expectOver(run);
  });
});

describe("a load that is replaced or left", () => {
  it.each(STAGES)("stops quietly while waiting on: %s", async (stage) => {
    const run = begin();
    await reach(run, stage);
    const before = [...run.log];
    run.load.cancel();
    expect(run.load.failed).toBe(false);
    expect(run.log).toEqual(before);
    await expectOver(run);
  });
});

describe("a load on a hidden page", () => {
  it("never counts the hidden time, whether hidden from the start or part way", async () => {
    page.hidden = true;
    const run = begin();
    await reach(run, "lighting");
    await vi.advanceTimersByTimeAsync(LOAD_STALL_MS * 5);
    expect(run.slow).toEqual([]);
    run.load.setHidden(false);
    await vi.advanceTimersByTimeAsync(LOAD_SLOW_MS + 1_000);
    expect(run.slow).toEqual([true]);
    run.load.setHidden(true);
    await vi.advanceTimersByTimeAsync(LOAD_STALL_MS * 5);
    expect(run.load.failed).toBe(false);
    run.load.setHidden(false);
    await prepare(run);
    expect(run.slow).toEqual([true, false]);
    expect(run.lastStep()).toBe("ready");
    run.load.presented();
    await expectOver(run);
  });

  it("gives up as stalled once the page has been back long enough", async () => {
    page.hidden = true;
    const run = begin();
    await reach(run, "compile");
    await vi.advanceTimersByTimeAsync(LOAD_STALL_MS * 5);
    run.load.setHidden(false);
    await vi.advanceTimersByTimeAsync(LOAD_STALL_MS - 2_000);
    expect(run.load.failed).toBe(false);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(run.lastStep()).toBe("failed stalled");
    await expectOver(run);
  });
});
