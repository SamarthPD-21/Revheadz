import { afterEach, describe, expect, it, vi } from "vitest";
import { createElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createLoadWatch, LOAD_LOST_MS, LOAD_SLOW_MS, LOAD_STALL_MS, type LoadFailure } from "../components/cruise/loadProgress";
import { CRUISE_FAILURE_TEXT, CruiseLoadFailure } from "../components/LoadingStage";
import { FrameTimings } from "../components/cruise/frameTimings";
import { vehicles } from "../lib/vehicles";

const fakeTime = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the load watch", () => {
  it("lets healthy work run well past four seconds, saying it is slow, then succeeds", async () => {
    fakeTime();
    const onFail = vi.fn();
    const onSlow = vi.fn();
    const watch = createLoadWatch({ isLost: () => false, onFail, onSlow });
    let complete!: () => void;
    const done = vi.fn();
    const gate = watch.wait(new Promise<void>(resolve => { complete = resolve; })).then(done);
    await vi.advanceTimersByTimeAsync(4_500);
    expect(done).not.toHaveBeenCalled();
    expect(onSlow).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(LOAD_SLOW_MS);
    expect(onSlow).toHaveBeenLastCalledWith(true);
    await vi.advanceTimersByTimeAsync(30_000);
    complete();
    await gate;
    expect(done).toHaveBeenCalledWith(true);
    expect(onSlow).toHaveBeenLastCalledWith(false);
    expect(watch.state).toBe("watching");
    watch.finish();
    expect(watch.state).toBe("done");
    expect(onFail).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never stalls while preparation keeps moving, however long it takes", async () => {
    fakeTime();
    const onFail = vi.fn();
    const watch = createLoadWatch({ isLost: () => false, onFail });
    for (let i = 0; i < 30; i++) {
      await vi.advanceTimersByTimeAsync(LOAD_STALL_MS / 2);
      watch.progress();
    }
    expect(onFail).not.toHaveBeenCalled();
    watch.finish();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives up as stalled only after a long silence on a shown page", async () => {
    fakeTime();
    const onFail = vi.fn();
    const watch = createLoadWatch({ isLost: () => false, onFail });
    const done = vi.fn();
    const gate = watch.wait(new Promise<void>(() => {})).then(done);
    await vi.advanceTimersByTimeAsync(LOAD_STALL_MS - 1_000);
    expect(onFail).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    await gate;
    expect(onFail).toHaveBeenCalledExactlyOnceWith("stalled");
    expect(done).toHaveBeenCalledWith(false);
    expect(watch.failure).toBe("stalled");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not count time while the page is hidden", async () => {
    fakeTime();
    const onFail = vi.fn();
    let lost = false;
    const watch = createLoadWatch({ isLost: () => lost, onFail, hidden: true });
    lost = true;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(onFail).not.toHaveBeenCalled();
    lost = false;
    watch.setHidden(false);
    await vi.advanceTimersByTimeAsync(LOAD_STALL_MS / 2);
    watch.setHidden(true);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    watch.setHidden(false);
    expect(onFail).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(LOAD_STALL_MS / 2);
    expect(onFail).toHaveBeenCalledExactlyOnceWith("stalled");
  });

  it("rides out a briefly lost context but gives up on one that stays lost", async () => {
    fakeTime();
    const onFail = vi.fn();
    let lost = true;
    const watch = createLoadWatch({ isLost: () => lost, onFail });
    await vi.advanceTimersByTimeAsync(LOAD_LOST_MS - 1_000);
    lost = false;
    await vi.advanceTimersByTimeAsync(1_000);
    lost = true;
    await vi.advanceTimersByTimeAsync(LOAD_LOST_MS - 1_000);
    expect(onFail).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onFail).toHaveBeenCalledExactlyOnceWith("lost");
    expect(watch.state).toBe("failed");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives up on a rejected step at once", async () => {
    fakeTime();
    const onFail = vi.fn();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const watch = createLoadWatch({ isLost: () => false, onFail });
    const other = vi.fn();
    void watch.wait(new Promise<void>(() => {})).then(other);
    await expect(watch.wait(Promise.reject(new Error("broken")))).resolves.toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(onFail).toHaveBeenCalledExactlyOnceWith("rejected");
    expect(other).toHaveBeenCalledWith(false);
    expect(error).toHaveBeenCalled();
    await expect(watch.wait(Promise.resolve())).resolves.toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels quietly, and ignores work that lands afterwards", async () => {
    fakeTime();
    const onFail = vi.fn();
    const watch = createLoadWatch({ isLost: () => true, onFail });
    let complete!: () => void;
    const done = vi.fn();
    const gate = watch.wait(new Promise<void>(resolve => { complete = resolve; })).then(done);
    watch.cancel();
    await gate;
    expect(done).toHaveBeenCalledExactlyOnceWith(false);
    complete();
    await vi.advanceTimersByTimeAsync(LOAD_STALL_MS * 2);
    expect(done).toHaveBeenCalledOnce();
    expect(onFail).not.toHaveBeenCalled();
    expect(watch.state).toBe("cancelled");
    watch.fail("stalled");
    expect(onFail).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("the recovery screen", () => {
  it("offers retry, another car and the Playground, and names what went wrong", () => {
    const vehicle = vehicles[0];
    const kinds: LoadFailure[] = ["unsupported", "lost", "rejected", "stalled"];
    for (const kind of kinds) {
      const html = renderToStaticMarkup(createElement(CruiseLoadFailure, { kind, name: vehicle.name, vehicleId: vehicle.id, onRetry: () => {} }));
      expect(html).toContain('role="alertdialog"');
      expect(html).toContain('aria-labelledby="cruise-failure-title"');
      expect(html).toContain('aria-describedby="cruise-failure-text"');
      expect(html).toMatch(/<button[^>]*type="button"[^>]*>Retry<\/button>/);
      expect(html).toMatch(/<a[^>]*href="\/cruise"[^>]*>Choose another car<\/a>/);
      expect(html).toMatch(new RegExp(`<a[^>]*href="/drive/${vehicle.id}"[^>]*>Playground</a>`));
      expect(html).toContain(CRUISE_FAILURE_TEXT[kind].replace("'", "&#x27;"));
    }
  });
});

type Fn = ReturnType<typeof vi.fn<(...args: unknown[]) => unknown>>;
interface FakeScene {
  paused: boolean;
  lost: boolean;
  beginFrame: Fn;
  stepCar: Fn;
  draw: Fn;
  drawPaused: Fn;
  precompile: Fn;
  prepareLighting: Fn;
  dispose: Fn;
  forceContextLoss: Fn;
  [key: string]: unknown;
}

function fakeScene(precompile: () => Promise<void>, prepareLighting: () => Promise<void> = () => Promise.resolve()): FakeScene {
  const scene: FakeScene = {
    paused: false,
    lost: false,
    beginFrame: vi.fn((dt: unknown) => dt),
    stepCar: vi.fn(),
    draw: vi.fn(),
    drawPaused: vi.fn(),
    forceContextLoss: vi.fn(),
    renderer: { getContext: () => ({ isContextLost: () => scene.lost }), forceContextLoss: () => scene.forceContextLoss() },
    timings: new FrameTimings(),
    placeNow: { x: 0, z: 0 },
    weather: { rain: 0, wet: 0, label: "Clear" },
    surface: { blocked: false, depth: 0, offRoad: false, slide: 0 },
    carAids: { tc: true, abs: true },
    grade: 0,
    traction: 1,
    brakeGrip: 1,
    scrub: 0,
    soundPlace: { overhead: 0, wall: 0, passing: Infinity },
    roadFeedback: {},
    journeyScenery: { landmarks: [] },
    s: 0,
    setGraphics: vi.fn(),
    resize: vi.fn(),
    primeTiles: vi.fn(),
    warmStep: () => 0,
    prepareLighting: vi.fn(prepareLighting),
    precompile: vi.fn(precompile),
    pace: vi.fn(),
    simulationDelta: (dt: number) => dt,
    syncAutoSteer: vi.fn(),
    takeImpact: () => null,
    bendAhead: () => [],
    takeFreshTiles: () => [],
    dispose: vi.fn(),
  };
  return scene;
}

/** How many times a fake scene has been asked for each part of a frame. */
const frameCalls = (scene: FakeScene) => ({
  beginFrame: scene.beginFrame.mock.calls.length, stepCar: scene.stepCar.mock.calls.length,
  draw: scene.draw.mock.calls.length, drawPaused: scene.drawPaused.mock.calls.length,
});
const NO_FRAMES = { beginFrame: 0, stepCar: 0, draw: 0, drawPaused: 0 };

type Props = Record<string, unknown> & { children?: ReactNode };

/** Mounts the cruise screen with a stand-in React, and lets a test step its frames and attempts by hand. */
async function mountCruise(scenes: FakeScene[]) {
  vi.resetModules();
  const vehicle = vehicles[0];
  const states: unknown[] = [];
  let stateIndex = 0;
  let sceneEffect: (() => (() => void) | undefined) | undefined;
  let exitEffect: typeof sceneEffect;
  let made = 0;
  vi.doMock("react", async (importOriginal) => ({
    ...await importOriginal<typeof import("react")>(),
    useState: (initial: unknown) => {
      const index = stateIndex++;
      if (!(index in states)) states[index] = typeof initial === "function" ? initial() : initial;
      return [states[index], (value: unknown) => {
        states[index] = typeof value === "function" ? value(states[index]) : value;
      }];
    },
    useRef: (current: unknown) => ({ current }),
    useEffect: (effect: typeof sceneEffect, deps?: unknown[]) => {
      if (deps?.includes(vehicle)) sceneEffect = effect;
      if (deps?.includes("leaving")) exitEffect = effect;
    },
    useLayoutEffect: () => {},
    useSyncExternalStore: (_: unknown, snapshot: () => unknown) => snapshot(),
  }));
  vi.doMock("next/navigation", () => ({ useRouter: () => ({}) }));
  vi.doMock("../components/cruise/scene", () => ({ CruiseScene: class { constructor() { return scenes[made++]; } } }));
  vi.doMock("../components/cruise/carGltf", () => ({
    hasAuthoredModel: () => false,
    loadCarModel: () => Promise.resolve(null),
  }));
  class FakeAudioContext {
    state = "suspended";
    destination = {};
    suspend() { return Promise.resolve(); }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
    createGain() { return { gain: { value: 1, setTargetAtTime() {} }, connect() {}, disconnect() {} }; }
    createBufferSource() { return { connect() {}, disconnect() {}, start() {}, stop() {}, playbackRate: { value: 1 } }; }
  }
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("window", Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }), setTimeout, clearTimeout }));
  const page = Object.assign(new EventTarget(), { documentElement: {}, hidden: false });
  vi.stubGlobal("document", page);
  vi.stubGlobal("location", { search: "" });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const queue = new Map<number, FrameRequestCallback>();
  let frameId = 0;
  vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => { queue.set(++frameId, draw); return frameId; });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => queue.delete(id));
  const refresh = (now: number) => {
    expect(queue.size).toBe(1);
    const [id, draw] = [...queue][0];
    queue.delete(id);
    draw(now);
  };
  const { AudioEngine } = await import("../lib/audio/AudioEngine");
  const { Ambience } = await import("../components/cruise/ambience");
  vi.spyOn(AudioEngine.prototype, "prepare").mockImplementation(() => {});
  vi.spyOn(AudioEngine.prototype, "download").mockResolvedValue(undefined);
  vi.spyOn(AudioEngine.prototype, "whenReady").mockResolvedValue(undefined);
  vi.spyOn(Ambience.prototype, "prepare").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { default: CruiseView } = await import("../components/cruise/CruiseView");
  const { Children, isValidElement } = await import("react");
  const { useCruiseLoading, CruiseLoadOverlay, CruiseLoadFailure: Failure } = await import("../components/LoadingStage");
  const { IgnitionButton } = await import("../components/IgnitionButton");
  const Render = () => {
    stateIndex = 0;
    const { controls, overlay } = useCruiseLoading();
    const view = CruiseView({ vehicle, prev: vehicle, next: vehicle, maxKmh: 300, garage: [], loadControls: controls });
    return Children.toArray([view.props.children, overlay]);
  };
  const find = (type: unknown) => Render().find(node => isValidElement(node) && node.type === type) as ReactElement<Props> | undefined;
  let dispose: (() => void) | undefined;
  return {
    vehicle,
    queue,
    refresh,
    page,
    overlay: () => find(CruiseLoadOverlay),
    failure: () => find(Failure),
    runExitEffect() {
      Render();
      if (!exitEffect) throw new Error("Expected the overlay exit effect");
      return exitEffect();
    },
    ignitions: () => {
      const buttons: Props[] = [];
      function visit(nodes: ReactNode) {
        Children.forEach(nodes, node => {
          if (!isValidElement<Props>(node)) return;
          if (node.type === IgnitionButton) buttons.push(node.props);
          else visit(node.props.children);
        });
      }
      visit(Render());
      return buttons;
    },
    /** Runs this attempt's scene effect, as React would after a commit, and lets it lay the road. */
    async start() {
      const [canvas] = Render();
      if (!isValidElement<{ ref: { current: unknown } }>(canvas) || canvas.type !== "canvas" || !sceneEffect) throw new Error("Expected the cruise canvas and scene effect");
      canvas.props.ref.current = new EventTarget();
      dispose = sceneEffect();
      await vi.advanceTimersByTimeAsync(0);
      refresh(performance.now());
      await vi.advanceTimersByTimeAsync(0);
    },
    /** The attempt's cleanup, as React runs it before the next one or on leaving. */
    end() {
      dispose?.();
      dispose = undefined;
    },
    cleanup() {
      dispose?.();
      vi.doUnmock("react");
      vi.doUnmock("next/navigation");
      vi.doUnmock("../components/cruise/scene");
      vi.doUnmock("../components/cruise/carGltf");
    },
  };
}

it("reveals both ignition controls even when the fade sends no animationend", async () => {
  fakeTime();
  const cruise = await mountCruise([fakeScene(() => Promise.resolve())]);
  try {
    await cruise.start();
    cruise.refresh(performance.now());
    expect(cruise.overlay()?.props).toMatchObject({ share: 1, out: true });
    const cleanup = cruise.runExitEffect();
    await vi.advanceTimersByTimeAsync(200);
    expect(cruise.ignitions()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(100);
    expect(cruise.overlay()).toBeUndefined();
    expect(cruise.ignitions()).toHaveLength(2);
    cleanup?.();
  } finally { cruise.cleanup(); }
}, 60_000);

describe("a cruise start that can't finish", () => {
  it("shows recovery instead of a start when preparation stalls, then retries cleanly on a fresh attempt", async () => {
    fakeTime();
    let lateCompile!: () => void;
    const stuck = fakeScene(() => new Promise<void>(resolve => { lateCompile = resolve; }));
    const healthy = fakeScene(() => Promise.resolve());
    const cruise = await mountCruise([stuck, healthy]);
    try {
      expect(cruise.ignitions()).toHaveLength(0);
      await cruise.start();
      expect(stuck.precompile).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(LOAD_SLOW_MS + 1_000);
      expect(cruise.overlay()?.props).toMatchObject({ slow: true, out: false });
      expect(cruise.ignitions()).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(LOAD_STALL_MS);

      const failure = cruise.failure();
      expect(failure?.props).toMatchObject({ kind: "stalled", vehicleId: cruise.vehicle.id });
      expect(cruise.overlay()).toBeUndefined();
      expect(cruise.ignitions()).toHaveLength(0);
      expect(frameCalls(stuck)).toEqual(NO_FRAMES);
      expect(cruise.queue.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);

      (failure!.props.onRetry as () => void)();
      expect(cruise.failure()).toBeUndefined();
      expect(cruise.overlay()?.props).toMatchObject({ share: 0, out: false, slow: false });
      expect(cruise.ignitions()).toHaveLength(0);
      cruise.end();
      expect(stuck.dispose).toHaveBeenCalledOnce();
      expect(stuck.forceContextLoss).toHaveBeenCalledOnce();

      await cruise.start();
      // the old attempt's compile landing late changes nothing
      lateCompile();
      await vi.advanceTimersByTimeAsync(0);
      expect(frameCalls(stuck)).toEqual(NO_FRAMES);
      const now = performance.now();
      cruise.refresh(now);
      cruise.refresh(now + 16);
      cruise.refresh(now + 33);
      expect(frameCalls(healthy)).toEqual({ beginFrame: 3, stepCar: 3, draw: 3, drawPaused: 0 });
      const exiting = cruise.overlay();
      expect(exiting?.props).toMatchObject({ share: 1, out: true });
      expect(cruise.ignitions()).toHaveLength(0);
      (exiting!.props.onClear as () => void)();
      expect(cruise.overlay()).toBeUndefined();
      const buttons = cruise.ignitions();
      expect(buttons.map(b => Boolean(b.compact))).toEqual([true, false]);
      expect(buttons.every(b => !b.disabled)).toBe(true);
      expect(buttons[0].onPress).toBe(buttons[1].onPress);
      expect(cruise.failure()).toBeUndefined();
      await vi.advanceTimersByTimeAsync(LOAD_STALL_MS * 2);
      expect(cruise.failure()).toBeUndefined();
      expect(vi.getTimerCount()).toBe(0);
      expect(cruise.queue.size).toBe(1);
    } finally { cruise.cleanup(); }
  }, 60_000);

  it("gives up on a context that stays lost during compilation", async () => {
    fakeTime();
    const scene = fakeScene(() => new Promise<void>(() => {}));
    const cruise = await mountCruise([scene]);
    try {
      await cruise.start();
      scene.lost = true;
      await vi.advanceTimersByTimeAsync(LOAD_LOST_MS + 1_000);
      expect(cruise.failure()?.props).toMatchObject({ kind: "lost" });
      expect(frameCalls(scene)).toEqual(NO_FRAMES);
      expect(cruise.queue.size).toBe(0);
      expect(cruise.ignitions()).toHaveLength(0);
    } finally { cruise.cleanup(); }
  }, 60_000);

  it("gives up on a rejected preparation step instead of starting half prepared", async () => {
    fakeTime();
    const scene = fakeScene(() => Promise.resolve(), () => Promise.reject(new Error("no lighting")));
    const cruise = await mountCruise([scene]);
    try {
      await cruise.start();
      expect(cruise.failure()?.props).toMatchObject({ kind: "rejected" });
      expect(scene.precompile).not.toHaveBeenCalled();
      expect(frameCalls(scene)).toEqual(NO_FRAMES);
      expect(cruise.queue.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    } finally { cruise.cleanup(); }
  }, 60_000);

  it("keeps waiting while the page is hidden, and counts again once it is back", async () => {
    fakeTime();
    const scene = fakeScene(() => new Promise<void>(() => {}));
    const cruise = await mountCruise([scene]);
    try {
      await cruise.start();
      cruise.page.hidden = true;
      cruise.page.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(cruise.failure()).toBeUndefined();
      cruise.page.hidden = false;
      cruise.page.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(LOAD_STALL_MS - 2_000);
      expect(cruise.failure()).toBeUndefined();
      await vi.advanceTimersByTimeAsync(2_000);
      expect(cruise.failure()?.props).toMatchObject({ kind: "stalled" });
    } finally { cruise.cleanup(); }
  }, 60_000);

  it("leaves no watch, loop or failure behind when the attempt is cancelled mid preparation", async () => {
    fakeTime();
    let complete!: () => void;
    const scene = fakeScene(() => new Promise<void>(resolve => { complete = resolve; }));
    const cruise = await mountCruise([scene]);
    try {
      await cruise.start();
      cruise.end();
      expect(scene.dispose).toHaveBeenCalledOnce();
      expect(scene.forceContextLoss).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
      complete();
      await vi.advanceTimersByTimeAsync(LOAD_STALL_MS * 2);
      expect(cruise.queue.size).toBe(0);
      expect(frameCalls(scene)).toEqual(NO_FRAMES);
      expect(cruise.failure()).toBeUndefined();
    } finally { cruise.cleanup(); }
  }, 60_000);
});
