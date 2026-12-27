import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CruiseSession, type CruiseSessionOptions } from "../components/cruise/CruiseSession";
import { WORLD_KEY, loadWorld } from "../components/cruise/driveSaver";
import { FrameTimings } from "../components/cruise/frameTimings";
import { HudWriter } from "../components/cruise/hudWriter";
import { LOAD_STALL_MS } from "../components/cruise/loadProgress";
import { DEFAULTS, graphicsOf } from "../components/cruise/settings";
import { BENCH_ROUTES } from "../lib/cruise/benchmark";
import { journeySlot, migrateJourney } from "../lib/cruise/journey";
import { slotKey } from "../lib/save/store";
import { Simulation } from "../lib/sim/Simulation";
import { vehicles } from "../lib/vehicles";

const fake = vi.hoisted(() => ({
  makeScene: (() => { throw Error("no scene"); }) as () => object,
  loadTiles: vi.fn(),
  saveTiles: vi.fn(),
}));
vi.mock("../components/cruise/scene", () => ({ CruiseScene: class { constructor() { return fake.makeScene(); } } }));
vi.mock("../components/cruise/carGltf", () => ({ hasAuthoredModel: () => false, loadCarModel: () => Promise.resolve(null) }));
vi.mock("../lib/cruise/tileCache", () => ({ loadTiles: fake.loadTiles, saveTiles: fake.saveTiles }));

/** Knows which listeners are on it, so a test can tell that none are left. */
class Target extends EventTarget {
  readonly held = new Set<string>();
  private readonly ids = new Map<unknown, number>();
  private key(type: string, listener: unknown) {
    if (!this.ids.has(listener)) this.ids.set(listener, this.ids.size);
    return `${type} ${this.ids.get(listener)}`;
  }
  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: AddEventListenerOptions | boolean) {
    const key = this.key(type, listener);
    this.held.add(key);
    if (typeof options === "object") options.signal?.addEventListener("abort", () => this.held.delete(key));
    super.addEventListener(type, listener, options);
  }
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: EventListenerOptions | boolean) {
    this.held.delete(this.key(type, listener));
    super.removeEventListener(type, listener, options);
  }
}

const PLACE = { roadVersion: 1, x: 5, z: 6, yaw: 0.5, s: 700, lane: 2, reached: 900 };
const SEED = 42;
const ALL = ["journey", "world", "tiles"];

/** Work a test lets finish when it chooses. */
function held() {
  let finish!: () => void;
  const work = new Promise<void>((resolve) => { finish = resolve; });
  return { work, finish };
}

function fakeScene(calls: string[]) {
  const scene = {
    paused: false,
    lost: false,
    setPaused: vi.fn((paused: boolean, reducedMotion?: boolean) => { void reducedMotion; scene.paused = paused; }),
    beginFrame: vi.fn((dt: number) => dt),
    stepCar: vi.fn(),
    draw: vi.fn<(dt: number, drive: object, look: { camera: string; hour: number }) => void>(),
    drawPaused: vi.fn(),
    renderer: {
      getContext: () => ({ isContextLost: () => scene.lost }),
      forceContextLoss: vi.fn(() => { calls.push("release"); }),
    },
    timings: new FrameTimings(),
    placeNow: PLACE,
    trip: 0,
    s: 700,
    weather: { rain: 0, wet: 0, label: "Clear" },
    surface: { blocked: false, depth: 0, offRoad: false, slide: 0 },
    carAids: { tc: true, abs: true, esc: true },
    grade: 0, traction: 1, brakeGrip: 1, scrub: 0,
    soundPlace: { overhead: 0, wall: 0, passing: Infinity },
    roadFeedback: {},
    journeyScenery: { landmarks: [] },
    setGraphics: vi.fn(),
    resize: vi.fn(),
    restore: vi.fn(),
    resetToRoad: vi.fn(),
    nudgeOrbit: vi.fn(),
    enableGpuProfiling: vi.fn(),
    primeTiles: vi.fn(),
    warmStep: vi.fn(() => 0),
    prepareLighting: vi.fn(() => Promise.resolve()),
    precompile: vi.fn(() => Promise.resolve()),
    pace: vi.fn(),
    simulationDelta: (dt: number) => dt,
    syncAutoSteer: vi.fn(),
    takeImpact: vi.fn((): { share: number; strength: number } | null => null),
    bendAhead: () => [],
    takeFreshTiles: () => [],
    dispose: vi.fn(() => { calls.push("dispose"); }),
  };
  return scene;
}

let calls: string[];
let win: Target & { matchMedia: () => { matches: boolean } };
let page: Target & { hidden: boolean };
let queue: Map<number, FrameRequestCallback>;
let observers: Set<object>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  calls = [];
  const data = new Map([[WORLD_KEY, JSON.stringify({ seed: SEED, place: PLACE, tripM: 100, tripS: 9 })]]);
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
      if (k === WORLD_KEY) calls.push("world");
      else if (k === slotKey(journeySlot)) calls.push("journey");
    },
    removeItem: (k: string) => { data.delete(k); },
  });
  fake.loadTiles.mockReset().mockResolvedValue(new Map());
  fake.saveTiles.mockReset().mockImplementation(() => { calls.push("tiles"); return Promise.resolve(); });
  win = Object.assign(new Target(), { matchMedia: () => ({ matches: false }) });
  page = Object.assign(new Target(), { hidden: false });
  queue = new Map();
  observers = new Set();
  let frameId = 0;
  vi.stubGlobal("window", win);
  vi.stubGlobal("document", page);
  vi.stubGlobal("location", { search: "" });
  vi.stubGlobal("ResizeObserver", class { observe() { observers.add(this); } disconnect() { observers.delete(this); } });
  vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => { queue.set(++frameId, draw); return frameId; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => queue.delete(id));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const settle = () => vi.advanceTimersByTimeAsync(0);
/** The screen refreshes once. */
function refresh(now = performance.now()) {
  expect(queue.size).toBe(1);
  const [id, draw] = [...queue][0];
  queue.delete(id);
  draw(now);
}

function setup(change: Partial<CruiseSessionOptions> = {}, scene = fakeScene(calls)) {
  fake.makeScene = () => scene;
  const vehicle = vehicles[0];
  const sim = new Simulation(vehicle);
  const audio = {
    prepare: vi.fn(), download: vi.fn(() => Promise.resolve()), whenReady: vi.fn(() => Promise.resolve()),
    update: vi.fn(), setEnclosure: vi.fn(),
  };
  const ambience = { prepare: vi.fn(), update: vi.fn(), impact: vi.fn() };
  const press = vi.fn();
  const canvas = Object.assign(new Target(), {
    clientWidth: 800, clientHeight: 600, setPointerCapture: vi.fn(), hasPointerCapture: () => true, releasePointerCapture: vi.fn(),
  });
  const callbacks = {
    onLoad: vi.fn(), onSlow: vi.fn(), onFail: vi.fn(), onReady: vi.fn(), onNumbers: vi.fn(), onClusterLive: vi.fn(), onDrive: vi.fn(),
    onSaved: vi.fn(), onDriven: vi.fn(), keepSettings: vi.fn(() => { calls.push("settings"); }),
  };
  const options: CruiseSessionOptions = {
    rig: { sim, audio, ambience, input: { apply: vi.fn() }, press },
    vehicle, seed: SEED, maxKmh: 300, bench: null, settings: DEFAULTS, journey: migrateJourney(null),
    canvas: canvas as unknown as HTMLCanvasElement, toast: null, announcement: null,
    hud: new HudWriter({ warning: () => null, map: () => null, grip: () => null }),
    hour: { current: 12 }, setKmh: { current: 100 },
    readPad: () => null, readSteer: () => 0, padLook: () => null, accent: () => "#fff", hudHidden: () => false,
    ...callbacks, ...change,
  };
  const session = new CruiseSession(options);
  return {
    session, scene, sim, audio, ambience, press, canvas, options, ...callbacks,
    /** Starts, lays the road and prepares everything: the next refresh is the first frame. */
    async load() {
      session.start();
      await settle();
      refresh();
      await settle();
    },
    async drive() {
      await this.load();
      refresh();
    },
  };
}

function expectNothingLeft(canvas: Target) {
  expect(queue.size).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
  expect([...win.held, ...page.held, ...canvas.held]).toEqual([]);
  expect(observers.size).toBe(0);
}

const pointer = (type: string, clientX: number, clientY: number) =>
  Object.assign(new Event(type), { pointerId: 1, pointerType: "mouse", button: 0, clientX, clientY });

describe("a cruise from start to first frame", () => {
  it("goes back to where the last drive stopped, prepares, and is ready once a driving frame is drawn", async () => {
    const cruise = setup();
    await cruise.load();
    const { scene } = cruise;
    expect(scene.restore).toHaveBeenCalledExactlyOnceWith(PLACE);
    expect(scene.trip).toBe(100);
    expect(scene.setGraphics).toHaveBeenCalledExactlyOnceWith(graphicsOf(DEFAULTS));
    expect(scene.prepareLighting).toHaveBeenCalledBefore(cruise.audio.whenReady);
    expect(cruise.audio.whenReady).toHaveBeenCalledBefore(scene.precompile);
    expect(cruise.onReady).not.toHaveBeenCalled();

    refresh();
    expect(scene.beginFrame).toHaveBeenCalledBefore(scene.stepCar);
    expect(scene.stepCar).toHaveBeenCalledBefore(scene.draw);
    expect(scene.draw).toHaveBeenCalledBefore(scene.takeImpact);
    expect(cruise.onLoad).toHaveBeenLastCalledWith(expect.objectContaining({ share: 1 }));
    expect(cruise.onReady).toHaveBeenCalledOnce();
    expect(cruise.press).not.toHaveBeenCalled();

    refresh(performance.now() + 17);
    expect(cruise.onReady).toHaveBeenCalledOnce();
    expect(cruise.onFail).not.toHaveBeenCalled();
    cruise.session.end();
  }, 60_000);

  it("waits for a frame that a working graphics context drew", async () => {
    const cruise = setup();
    await cruise.load();
    cruise.scene.lost = true;
    const now = performance.now();
    refresh(now);
    expect(cruise.scene.draw).toHaveBeenCalledOnce();
    expect(cruise.onReady).not.toHaveBeenCalled();
    cruise.scene.lost = false;
    refresh(now + 17);
    expect(cruise.onReady).toHaveBeenCalledOnce();
    cruise.session.end();
  }, 60_000);

  it("starts the engine of a moving benchmark, pressing again until the loading screen lets it", async () => {
    const bench = BENCH_ROUTES.highway;
    const cruise = setup({ bench });
    await cruise.load();
    expect(cruise.press).not.toHaveBeenCalled();
    refresh();
    // ignored: the overlay was still up
    refresh(performance.now() + 17);
    expect(cruise.press).toHaveBeenCalledTimes(2);
    cruise.sim.toggleIgnition();
    refresh(performance.now() + 34);
    refresh(performance.now() + 51);
    expect(cruise.press).toHaveBeenCalledTimes(2);
    expect(cruise.options.setKmh.current).toBe(bench.kmh);
    expect(cruise.scene.restore).not.toHaveBeenCalled();
    // a fixed step, whatever the screen's own pace
    expect(cruise.scene.beginFrame).toHaveBeenLastCalledWith(1 / 60, expect.anything());
    cruise.session.end();
  }, 60_000);

  it("leaves a parked benchmark switched off", async () => {
    const cruise = setup({ bench: BENCH_ROUTES.parked });
    await cruise.load();
    refresh();
    refresh(performance.now() + 17);
    expect(cruise.press).not.toHaveBeenCalled();
    cruise.session.end();
  }, 60_000);

  it("starts a surveyed benchmark at its place on the road", async () => {
    const cruise = setup({ bench: BENCH_ROUTES.water });
    await cruise.load();
    expect(cruise.scene.restore).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ s: 3460 }));
    cruise.session.end();
  }, 60_000);

  it("hands over the slow numbers a few times a second", async () => {
    const cruise = setup();
    await cruise.drive();
    const now = performance.now();
    const before = cruise.onNumbers.mock.calls.length;
    for (let at = 17; at <= 1000; at += 17) refresh(now + at);
    expect(cruise.onNumbers.mock.calls.length - before).toBeGreaterThanOrEqual(1);
    expect(cruise.onNumbers.mock.calls.length - before).toBeLessThanOrEqual(3);
    expect(cruise.onNumbers).toHaveBeenLastCalledWith(expect.objectContaining({ weather: "Clear", tripM: 100, tripS: 9, setKmh: 100, night: false }));
    cruise.session.end();
  }, 60_000);

  it("brings the gauges up when the engine hits its limiter, and lets them go after the hold", async () => {
    const cruise = setup();
    await cruise.drive();
    const now = performance.now();
    expect(cruise.onClusterLive).toHaveBeenLastCalledWith(false);
    cruise.session.limiter();
    refresh(now + 17);
    expect(cruise.onClusterLive).toHaveBeenLastCalledWith(true);
    refresh(now + 5000);
    expect(cruise.onClusterLive).toHaveBeenLastCalledWith(false);
    expect(cruise.onClusterLive).toHaveBeenCalledTimes(3);
    cruise.session.end();
  }, 60_000);
});

describe("ending a cruise while it loads", () => {
  type Cruise = ReturnType<typeof setup>;
  /** How far each load gets, and the work still under way when it is left. */
  const stages: [string, (cruise: Cruise, work: Promise<void>) => void, number][] = [
    ["the saved map is being read", (_, work) => fake.loadTiles.mockReturnValue(work.then(() => new Map())), 0],
    ["the road is being laid", ({ scene }) => scene.warmStep.mockReturnValue(5), 1],
    ["the lighting is being prepared", ({ scene }, work) => scene.prepareLighting.mockReturnValue(work), 1],
    ["the sounds are being prepared", ({ audio }, work) => audio.whenReady.mockReturnValue(work), 1],
    ["the shaders are being compiled", ({ scene }, work) => scene.precompile.mockReturnValue(work), 1],
  ];
  it.each(stages)("saves nothing and leaves nothing behind while %s", async (_, hold, refreshes) => {
    const cruise = setup();
    const { work, finish } = held();
    hold(cruise, work);
    cruise.session.start();
    await settle();
    for (let i = 0; i < refreshes; i++) refresh();
    await settle();
    cruise.session.end();
    expect(calls).toEqual(["settings", "dispose"]);
    expectNothingLeft(cruise.canvas);

    finish();
    await vi.advanceTimersByTimeAsync(LOAD_STALL_MS * 2);
    expectNothingLeft(cruise.canvas);
    expect(cruise.scene.draw).not.toHaveBeenCalled();
    expect(cruise.onReady).not.toHaveBeenCalled();
    expect(cruise.onFail).not.toHaveBeenCalled();
    expect(cruise.scene.renderer.forceContextLoss).not.toHaveBeenCalled();
  }, 60_000);

  it("keeps the drive once the road is ready, even before its first frame", async () => {
    const cruise = setup();
    await cruise.load();
    cruise.session.end();
    expect(calls).toEqual([...ALL, "settings", "dispose"]);
    expect(cruise.onReady).not.toHaveBeenCalled();
    expectNothingLeft(cruise.canvas);
  }, 60_000);
});

describe("pausing", () => {
  it("draws paused frames without driving, then drives on", async () => {
    const cruise = setup();
    await cruise.drive();
    const { scene, sim, session } = cruise;
    const advance = vi.spyOn(sim, "advance");
    const now = performance.now();
    session.setPaused(true, true);
    expect(scene.setPaused).toHaveBeenLastCalledWith(true, true);
    refresh(now + 17);
    refresh(now + 34);
    expect(scene.drawPaused).toHaveBeenCalledTimes(2);
    expect(scene.draw).toHaveBeenCalledOnce();
    expect(advance).not.toHaveBeenCalled();

    session.setPaused(false, false);
    refresh(now + 51);
    expect(scene.drawPaused).toHaveBeenCalledTimes(2);
    expect(scene.draw).toHaveBeenCalledTimes(2);
    expect(advance).toHaveBeenCalledOnce();
    session.end();
  }, 60_000);

  it("keeps loading up when paused before the first frame", async () => {
    const cruise = setup();
    await cruise.load();
    const now = performance.now();
    cruise.session.setPaused(true, false);
    refresh(now);
    expect(cruise.scene.drawPaused).toHaveBeenCalledOnce();
    expect(cruise.onReady).not.toHaveBeenCalled();
    cruise.session.setPaused(false, false);
    refresh(now + 17);
    expect(cruise.onReady).toHaveBeenCalledOnce();
    cruise.session.end();
  }, 60_000);
});

describe("while driving", () => {
  it("draws with new settings from the next frame, and moves the shared hour on", async () => {
    const cruise = setup();
    await cruise.drive();
    const settings = { ...DEFAULTS, camera: "hood" as const, bloom: false };
    cruise.session.apply(settings);
    expect(cruise.scene.setGraphics).toHaveBeenLastCalledWith(graphicsOf(settings));
    refresh(performance.now() + 17);
    expect(cruise.scene.draw.mock.lastCall![2]).toMatchObject({ camera: "hood" });
    expect(cruise.options.hour.current).toBeGreaterThan(12);
    cruise.session.end();
    expect(cruise.keepSettings).toHaveBeenCalledExactlyOnceWith({ ...settings, hour: cruise.options.hour.current });
  }, 60_000);

  it("turns the camera as the scene is dragged, but not while paused", async () => {
    const cruise = setup();
    await cruise.drive();
    const { canvas, scene, session } = cruise;
    canvas.dispatchEvent(pointer("pointerdown", 10, 10));
    win.dispatchEvent(pointer("pointermove", 15, 7));
    expect(scene.nudgeOrbit).toHaveBeenCalledExactlyOnceWith(5, -3);
    win.dispatchEvent(pointer("pointerup", 15, 7));
    win.dispatchEvent(pointer("pointermove", 30, 30));
    session.setPaused(true, false);
    canvas.dispatchEvent(pointer("pointerdown", 10, 10));
    win.dispatchEvent(pointer("pointermove", 20, 20));
    expect(scene.nudgeOrbit).toHaveBeenCalledOnce();
    session.end();
  }, 60_000);

  it("takes what a knock cost off the speed, and sounds it", async () => {
    const cruise = setup();
    await cruise.load();
    const bump = vi.spyOn(cruise.sim, "bump");
    cruise.scene.takeImpact.mockReturnValueOnce({ share: 0.3, strength: 3 });
    refresh();
    expect(bump).toHaveBeenCalledExactlyOnceWith(0.3);
    expect(cruise.ambience.impact).toHaveBeenCalledExactlyOnceWith(3);
    cruise.session.end();
  }, 60_000);

  it("puts the car back on the road only when there is one", async () => {
    const cruise = setup();
    expect(cruise.session.recover()).toBe(false);
    cruise.session.start();
    expect(cruise.session.recover()).toBe(true);
    expect(cruise.scene.resetToRoad).toHaveBeenCalledOnce();
    cruise.session.end();
    expect(cruise.session.recover()).toBe(false);
  }, 60_000);

  it("saves when asked and when hidden", async () => {
    const cruise = setup();
    await cruise.drive();
    cruise.session.save();
    expect(calls.splice(0)).toEqual(ALL);
    expect(cruise.onSaved).toHaveBeenCalledOnce();
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    expect(calls.splice(0)).toEqual(ALL);
    expect(loadWorld()).toMatchObject({ seed: SEED, place: PLACE, tripM: 100 });
    cruise.session.end();
  }, 60_000);
});

describe("a start that fails", () => {
  it("saves nothing, and gives its graphics context back once ended", async () => {
    const cruise = setup();
    cruise.scene.precompile.mockReturnValue(new Promise(() => {}));
    await cruise.load();
    await vi.advanceTimersByTimeAsync(LOAD_STALL_MS);
    expect(cruise.onFail).toHaveBeenCalledExactlyOnceWith("stalled");
    expect(cruise.onSlow).toHaveBeenLastCalledWith(false);
    expect(queue.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    page.hidden = true;
    page.dispatchEvent(new Event("visibilitychange"));
    win.dispatchEvent(new Event("pagehide"));
    expect(calls).toEqual([]);
    cruise.session.end();
    expect(calls).toEqual(["settings", "dispose", "release"]);
    expectNothingLeft(cruise.canvas);
  }, 60_000);

  it("stops drawing when the context is lost after the road was ready but never drawn", async () => {
    const cruise = setup();
    await cruise.load();
    cruise.scene.lost = true;
    await vi.advanceTimersByTimeAsync(LOAD_STALL_MS);
    expect(cruise.onFail).toHaveBeenCalledExactlyOnceWith("lost");
    expect(queue.size).toBe(0);
    cruise.session.end();
    expect(calls).toEqual(["settings", "dispose", "release"]);
    expectNothingLeft(cruise.canvas);
  }, 60_000);

  it("says so when there are no 3D graphics at all", async () => {
    const cruise = setup();
    fake.makeScene = () => { throw Error("no WebGL"); };
    cruise.session.start();
    expect(cruise.onFail).not.toHaveBeenCalled();
    await settle();
    expect(cruise.onFail).toHaveBeenCalledExactlyOnceWith("unsupported");
    cruise.session.end();
    expect(calls).toEqual([]);
    expectNothingLeft(cruise.canvas);

    const left = setup();
    fake.makeScene = () => { throw Error("no WebGL"); };
    left.session.start();
    left.session.end();
    await settle();
    expect(left.onFail).not.toHaveBeenCalled();
    expectNothingLeft(left.canvas);
  }, 60_000);
});

describe("ending a drive", () => {
  it("saves first, then lets everything go", async () => {
    const setKmh = { current: 80 };
    const cruise = setup({ setKmh });
    await cruise.drive();
    setKmh.current = 0;
    cruise.session.end();
    expect(calls).toEqual([...ALL, "settings", "dispose"]);
    // the next road carries on at the speed this one was set to
    expect(setKmh.current).toBe(80);
    expect(cruise.session.scene).toBeNull();
    expectNothingLeft(cruise.canvas);
  }, 60_000);

  it("is safe to end twice, and to use afterwards", async () => {
    const cruise = setup();
    await cruise.drive();
    cruise.session.end();
    const after = [...calls];
    const { session, scene } = cruise;
    session.end();
    session.save();
    session.setPaused(true, false);
    session.apply(DEFAULTS);
    session.limiter();
    session.start();
    await settle();
    expect(calls).toEqual(after);
    expect(scene.dispose).toHaveBeenCalledOnce();
    expect(scene.setPaused).not.toHaveBeenCalled();
    expect(scene.setGraphics).toHaveBeenCalledOnce();
    expectNothingLeft(cruise.canvas);
  }, 60_000);

  it("is safe to end before it was started", () => {
    const cruise = setup();
    cruise.session.end();
    expect(calls).toEqual([]);
    expectNothingLeft(cruise.canvas);
  });
});
