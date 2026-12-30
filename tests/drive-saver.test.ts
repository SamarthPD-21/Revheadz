import type { ReactElement, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DriveSaver, SAVE_MS, WORLD_KEY, loadWorld, saveWorld, type DriveSaverOptions } from "../components/cruise/driveSaver";
import { FrameTimings } from "../components/cruise/frameTimings";
import { Ambience } from "../components/cruise/ambience";
import { AudioEngine } from "../lib/audio/AudioEngine";
import { journeySlot, loadJourney, migrateJourney, newDrive } from "../lib/cruise/journey";
import { slotKey } from "../lib/save/store";
import { vehicles } from "../lib/vehicles";

const fake = vi.hoisted(() => ({
  saveTiles: vi.fn(),
  scene: null as unknown,
  states: [] as unknown[],
  stateIndex: 0,
  sceneEffect: undefined as (() => (() => void) | undefined) | undefined,
  vehicle: null as unknown,
  refs: [] as { current: unknown }[],
  refIndex: 0,
  push: vi.fn(),
}));

vi.mock("../lib/cruise/tileCache", () => ({
  saveTiles: fake.saveTiles,
  loadTiles: () => Promise.resolve(new Map()),
  forgetRoad: () => Promise.resolve(),
}));
vi.mock("react", async (importOriginal) => ({
  ...await importOriginal<typeof import("react")>(),
  useState: (initial: unknown) => {
    const index = fake.stateIndex++;
    if (!(index in fake.states)) fake.states[index] = typeof initial === "function" ? initial() : initial;
    return [fake.states[index], (value: unknown) => {
      fake.states[index] = typeof value === "function" ? value(fake.states[index]) : value;
    }];
  },
  useRef: (current: unknown) => fake.refs[fake.refIndex++] ??= { current },
  useEffect: (effect: typeof fake.sceneEffect, deps?: unknown[]) => {
    if (deps?.includes(fake.vehicle)) fake.sceneEffect = effect;
  },
  useLayoutEffect: () => {},
  useSyncExternalStore: (_: unknown, snapshot: () => unknown) => snapshot(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: fake.push }) }));
vi.mock("../components/cruise/scene", () => ({ CruiseScene: class { constructor() { return fake.scene as object; } } }));
vi.mock("../components/cruise/carGltf", () => ({ hasAuthoredModel: () => false, loadCarModel: () => Promise.resolve(null) }));

const PLACE = { roadVersion: 1, x: 5, z: 6, yaw: 0.5, s: 700, lane: 2, reached: 900 };
const ALL = ["journey", "world", "tiles"];
let data: Map<string, string>;
type ScreenProps = { children: ReactNode; onClickCapture: (event: unknown) => void };
/** Every write of a drive, in order. */
let writes: string[];

beforeEach(() => {
  data = new Map();
  writes = [];
  fake.saveTiles.mockReset().mockImplementation(() => { writes.push("tiles"); return Promise.resolve(); });
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
      if (k === WORLD_KEY) writes.push("world");
      else if (k === slotKey(journeySlot)) writes.push("journey");
    },
    removeItem: (k: string) => { data.delete(k); },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function setup(options: Partial<DriveSaverOptions> = {}) {
  const journey = migrateJourney(null, { coupe: 12 });
  const drive = newDrive("Coupe");
  const tiles = [{ key: "0,0", data: {} }];
  const scene = { timings: new FrameTimings(), placeNow: PLACE, trip: 1200, takeFreshTiles: () => tiles };
  const onSaved = vi.fn<DriveSaverOptions["onSaved"]>();
  const saver = new DriveSaver({
    scene: scene as unknown as DriveSaverOptions["scene"], seed: 42, bench: false, journey, drive,
    tripSeconds: () => 60, failed: () => false, onSaved, now: 1000, ...options,
  });
  return { saver, journey, drive, scene, tiles, onSaved };
}

describe("saving a drive", () => {
  it("writes the journey, the place on the road and the map, in that order", () => {
    const { saver, drive, journey, tiles } = setup();
    drive.metres = 6000;
    drive.bestFlow = 70;
    saver.save();
    expect(writes).toEqual(ALL);
    expect(loadJourney()).toMatchObject({ longestKm: 6, bestFlow: 70, cars: { coupe: 12 }, lastDrive: { car: "Coupe", metres: 6000 } });
    expect(journey.lastDrive).toBe(drive);
    expect(loadWorld()).toEqual({ seed: 42, place: PLACE, tripM: 1200, tripS: 60 });
    expect(fake.saveTiles).toHaveBeenCalledWith(42, tiles);
  });

  it("hands the panel copies the drive can't change afterwards", () => {
    const { saver, drive, journey, onSaved } = setup();
    drive.places.push("Lake");
    drive.placeIds.push("42:1");
    journey.places["42:1"] = "Lake";
    saver.save();
    const [shownDrive, shownJourney] = onSaved.mock.calls[0];
    drive.places.push("Summit");
    drive.placeIds.push("42:2");
    journey.cars.coupe = 99;
    journey.places["42:2"] = "Summit";
    expect(shownDrive).toMatchObject({ car: "Coupe", places: ["Lake"], placeIds: ["42:1"] });
    expect(shownJourney.cars.coupe).toBe(12);
    expect(shownJourney.places).toEqual({ "42:1": "Lake" });
  });

  it("times each save", () => {
    const { saver, scene } = setup();
    scene.timings.enabled = true;
    saver.save();
    expect(scene.timings.samples.save.count).toBe(1);
  });

  it("saves every 30 seconds of frames, counted from the last timed save", () => {
    const { saver, onSaved } = setup();
    saver.tick(1000 + SAVE_MS);
    expect(onSaved).not.toHaveBeenCalled();
    saver.tick(1001 + SAVE_MS);
    expect(onSaved).toHaveBeenCalledTimes(1);
    saver.tick(1017 + SAVE_MS);
    // a save asked for in between doesn't put the next timed one off
    saver.save();
    expect(onSaved).toHaveBeenCalledTimes(2);
    saver.tick(1001 + SAVE_MS * 2);
    expect(onSaved).toHaveBeenCalledTimes(2);
    saver.tick(1002 + SAVE_MS * 2);
    expect(onSaved).toHaveBeenCalledTimes(3);
  });

  it("saves when hidden, unless the start was given up", () => {
    let failed = false;
    const { saver } = setup({ failed: () => failed });
    saver.hidden();
    expect(writes).toEqual(ALL);
    failed = true;
    saver.hidden();
    expect(writes).toEqual(ALL);
  });

  it.each([
    [true, false, ALL],
    [false, false, []],
    [false, true, []],
    [true, true, []],
  ])("on leaving with ready=%s and failed=%s", (ready, failed, expected) => {
    const { saver, onSaved } = setup();
    saver.end({ ready, failed });
    expect(writes).toEqual(expected);
    expect(onSaved).toHaveBeenCalledTimes(expected.length ? 1 : 0);
  });

  it("keeps a benchmark's journey and map, but never its place on the road", () => {
    const { saver } = setup({ bench: true });
    saver.save();
    saver.tick(1001 + SAVE_MS);
    saver.hidden();
    saver.end({ ready: true, failed: false });
    expect(writes).toEqual(Array(4).fill(["journey", "tiles"]).flat());
    expect(data.has(WORLD_KEY)).toBe(false);
  });

  it("forgets the road when asked, and survives broken or blocked storage", () => {
    saveWorld({ seed: 7, place: PLACE, tripM: 0, tripS: 0 });
    expect(loadWorld()?.seed).toBe(7);
    saveWorld(null);
    expect(loadWorld()).toBeNull();
    data.set(WORLD_KEY, "{");
    expect(loadWorld()).toBeNull();
    const refuse = () => { throw Error("blocked"); };
    vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse, removeItem: refuse });
    expect(loadWorld()).toBeNull();
    expect(() => setup().saver.save()).not.toThrow();
  });
});

describe("when the cruise screen saves", () => {
  /** The real screen with its scene effect mounted, on a stand-in scene. */
  async function open({ search = "", warmStep = () => 0 }: { search?: string; warmStep?: () => number } = {}) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const vehicle = vehicles[0];
    fake.states = [];
    fake.stateIndex = 0;
    fake.refs = [];
    fake.refIndex = 0;
    fake.push.mockReset();
    fake.sceneEffect = undefined;
    fake.vehicle = vehicle;
    data.set(WORLD_KEY, JSON.stringify({ seed: 42, place: PLACE, tripM: 100, tripS: 9 }));
    fake.scene = {
      paused: false, beginFrame: (dt: number) => dt, stepCar: () => {}, draw: () => {}, drawPaused: () => {}, timings: new FrameTimings(), placeNow: PLACE, trip: 0, s: 700,
      renderer: { getContext: () => ({ isContextLost: () => false }), forceContextLoss: () => {} },
      weather: { rain: 0, wet: 0, label: "Clear" }, surface: { blocked: false, depth: 0, offRoad: false, slide: 0 },
      carAids: { tc: true, abs: true }, grade: 0, traction: 1, brakeGrip: 1, scrub: 0,
      soundPlace: { overhead: 0, wall: 0, passing: Infinity }, roadFeedback: {}, journeyScenery: { landmarks: [] },
      setGraphics: () => {}, resize: () => {}, primeTiles: () => {}, warmStep, restore: () => {}, enableGpuProfiling: () => {},
      prepareLighting: () => Promise.resolve(), precompile: () => Promise.resolve(), pace: () => {},
      simulationDelta: (dt: number) => dt, syncAutoSteer: () => {}, takeImpact: () => null, bendAhead: () => [],
      takeFreshTiles: () => [], dispose: () => {},
    };
    const page = Object.assign(new EventTarget(), { documentElement: {}, hidden: false });
    const win = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }) });
    vi.stubGlobal("window", win);
    vi.stubGlobal("document", page);
    vi.stubGlobal("location", { search });
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    const queue = new Map<number, FrameRequestCallback>();
    let frameId = 0;
    vi.stubGlobal("requestAnimationFrame", (draw: FrameRequestCallback) => { queue.set(++frameId, draw); return frameId; });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => queue.delete(id));
    vi.spyOn(AudioEngine.prototype, "prepare").mockImplementation(() => {});
    vi.spyOn(AudioEngine.prototype, "download").mockResolvedValue(undefined);
    vi.spyOn(AudioEngine.prototype, "whenReady").mockResolvedValue(undefined);
    vi.spyOn(Ambience.prototype, "prepare").mockImplementation(() => {});
    const { default: CruiseView } = await import("../components/cruise/CruiseView");
    const { Children } = await import("react");
    const { useCruiseLoading } = await import("../components/LoadingStage");
    const Screen = () => CruiseView({ vehicle, prev: vehicle, next: vehicle, maxKmh: 300, garage: [], loadControls: useCruiseLoading().controls });
    const render = () => {
      fake.stateIndex = 0;
      fake.refIndex = 0;
      return Screen();
    };
    const [canvas] = Children.toArray(render().props.children);
    (canvas as unknown as { props: { ref: { current: EventTarget } } }).props.ref.current = new EventTarget();
    const unmount = fake.sceneEffect!()!;
    const settle = () => vi.advanceTimersByTimeAsync(0);
    const refresh = (now: number) => {
      const [id, draw] = [...queue][0];
      queue.delete(id);
      draw(now);
    };
    const see = (hidden: boolean) => { page.hidden = hidden; page.dispatchEvent(new Event("visibilitychange")); };
    return {
      render, refresh, unmount,
      /** The loading screen has faded, so the drive takes presses. */
      clear: () => {
        refresh(performance.now());
        const phase = fake.states.indexOf("leaving");
        if (phase < 0) throw new Error("The first driving frame was not drawn");
        fake.states[phase] = "ready";
      },
      load: async () => { await settle(); refresh(performance.now()); await settle(); },
      hide: () => see(true),
      show: () => see(false),
      leave: () => { win.dispatchEvent(new Event("pagehide")); },
      /** What was written since the last time this was asked. */
      written: () => writes.splice(0),
    };
  }

  it("saves on hiding, but not on leaving, while the road is still loading", async () => {
    const view = await open();
    view.hide();
    expect(view.written()).toEqual(ALL);
    view.show();
    expect(view.written()).toEqual([]);
    view.leave();
    expect(view.written()).toEqual([]);
    view.unmount();
    expect(view.written()).toEqual([]);
  }, 60_000);

  it("saves every 30 seconds, on hiding, on leaving the page and on unmounting once the road is ready", async () => {
    const view = await open();
    const opened = performance.now();
    await view.load();
    expect(view.written()).toEqual([]);
    view.refresh(opened + SAVE_MS);
    expect(view.written()).toEqual([]);
    view.refresh(opened + SAVE_MS + 20);
    expect(view.written()).toEqual(ALL);
    view.refresh(opened + SAVE_MS + 40);
    expect(view.written()).toEqual([]);
    view.hide();
    expect(view.written()).toEqual(ALL);
    view.leave();
    expect(view.written()).toEqual(ALL);
    view.unmount();
    expect(view.written()).toEqual(ALL);
    // nothing is listening any more
    view.hide();
    view.leave();
    expect(view.written()).toEqual([]);
  }, 60_000);

  it("saves nothing after a failed start", async () => {
    const view = await open({ warmStep: () => { throw Error("no road"); } });
    await view.load();
    view.hide();
    expect(view.written()).toEqual([]);
    view.leave();
    expect(view.written()).toEqual([]);
    view.unmount();
    expect(view.written()).toEqual([]);
  }, 60_000);

  /** A press on the top-left back control, as the screen's own click handler sees it. */
  async function pressBack(screen: ReactElement<ScreenProps>) {
    const { Children } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { CruiseBack } = await import("../components/cruise/CruiseBack");
    const back = Children.toArray(screen.props.children).find((el) => (el as ReactElement).type === CruiseBack) as ReactElement;
    const href = renderToStaticMarkup(back).match(/href="([^"]*)"/)![1];
    const event = {
      target: { closest: () => ({ getAttribute: () => href, target: "" }) },
      defaultPrevented: false, preventDefault: vi.fn(), stopPropagation: vi.fn(),
    };
    screen.props.onClickCapture(event);
    return { href, held: event.preventDefault.mock.calls.length > 0 };
  }

  it("saves a short drive on the way back to the car selection", async () => {
    const view = await open();
    await view.load();
    view.clear();
    view.written();
    expect(await pressBack(view.render())).toEqual({ href: "/cruise", held: false });
    expect(view.written()).toEqual(ALL);
    view.unmount();
  }, 60_000);

  it("saves and asks first after a long drive, then goes to the car selection", async () => {
    const journeys = await import("../lib/cruise/journey");
    const made = vi.spyOn(journeys, "newDrive");
    const view = await open();
    await view.load();
    view.clear();
    for (const result of made.mock.results) (result.value as { metres: number }).metres = 6000;
    view.written();
    expect(await pressBack(view.render())).toEqual({ href: "/cruise", held: true });
    expect(view.written()).toEqual(ALL);
    expect(fake.push).not.toHaveBeenCalled();
    const { Children, isValidElement } = await import("react");
    const { SettingsPanel } = await import("../components/cruise/SettingsPanel");
    const { DriveSummary } = await import("../components/cruise/JourneyPanel");
    const panel = Children.toArray(view.render().props.children)
      .find((el) => isValidElement(el) && el.type === SettingsPanel) as ReactElement<{ driveSummary: ReactElement<{ children: ReactNode }> }>;
    const summary = Children.toArray(panel.props.driveSummary.props.children)
      .find((el) => isValidElement(el) && el.type === DriveSummary) as ReactElement<{ onLeave: () => void }>;
    summary.props.onLeave();
    expect(fake.push).toHaveBeenCalledWith("/cruise");
    view.unmount();
  }, 60_000);

  it("offers the way back while the road is still loading", async () => {
    const { createElement } = await import("react");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const { CruiseLoadOverlay } = await import("../components/LoadingStage");
    const html = renderToStaticMarkup(createElement(CruiseLoadOverlay, { share: 0.2, stage: "Laying the road" }));
    expect(html).toContain('aria-label="Back to car selection"');
    expect(html).toContain('href="/cruise"');
  }, 60_000);

  it("keeps the road you were on through a benchmark", async () => {
    const view = await open({ search: "?debug&bench=parked" });
    const before = data.get(WORLD_KEY);
    await view.load();
    view.hide();
    view.leave();
    view.unmount();
    expect(view.written()).toEqual(Array(3).fill(["journey", "tiles"]).flat());
    expect(data.get(WORLD_KEY)).toBe(before);
  }, 60_000);
});
