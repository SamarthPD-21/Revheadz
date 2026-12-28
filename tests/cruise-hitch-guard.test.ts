import { RANGES, World } from "../components/cruise/world";
import { afterEach, expect, it, vi } from "vitest";
import * as THREE from "three";
import { JourneyScenery } from "../components/cruise/journeyScenery";
import { CameraFade } from "../components/cruise/cameraFade";
import { FrameTimings } from "../components/cruise/frameTimings";
import { RoadDetails } from "../components/cruise/roadDetails";
import { Landscape } from "../lib/cruise/terrain";
import { landmarkFor, landmarkSteps, passLandmarks } from "../lib/cruise/landmarks";
import { advanceJourney, crossedMilestone, migrateJourney, newDrive } from "../lib/cruise/journey";
import { OneShots } from "../lib/audio/OneShots";
import { AudioEngine } from "../lib/audio/AudioEngine";
import { Ambience } from "../components/cruise/ambience";
import { vehicles } from "../lib/vehicles";
import { PostPipeline } from "../components/cruise/postPipeline";
import { DEFAULTS, PRESETS, graphicsOf, presetPatch } from "../components/cruise/settings";
import { sceneStub } from "./sceneStub";
import { FIXED_WEATHER } from "../lib/cruise/forecast";
import { stubRenderer } from "./stubRenderer";

afterEach(() => vi.unstubAllGlobals());

it("keeps kilometre and landmark crossings below the frame budget without writing storage", () => {
  const j = migrateJourney(null, { car: 9.999 });
  const d = newDrive("Car");
  const place = { id: "42:1", s: 2000, name: "Avel", kind: "Lake" as const, elevation: 4, x: 0, z: 0, heading: 0 };
  const places = [place];
  const write = vi.fn();
  vi.stubGlobal("localStorage", { setItem: write });
  let longest = 0;
  for (let i = 0; i < 1000; i++) {
    delete j.places[place.id];
    d.places.length = d.placeIds.length = 0;
    const at = performance.now();
    advanceJourney(j, d, "car", 120, 1 / 60);
    crossedMilestone(9.999, 10.001);
    passLandmarks(j, d, places, 1999, 2001, true);
    longest = Math.max(longest, performance.now() - at);
  }
  console.info(`crossing handler worst: ${longest.toFixed(3)} ms`);
  expect(longest).toBeLessThan(16.7);
  expect(write).not.toHaveBeenCalled();
  expect(d.placeIds).toEqual([place.id]);
});

it("prepares future places in bounded slices and preserves deterministic landmarks", () => {
  const land = new Landscape(42);
  const work = landmarkSteps(land, 9);
  let result = work.next(), slices = 1;
  while (!result.done) { slices++; result = work.next(); }
  expect(slices).toBeGreaterThan(30);
  expect(result.value).toEqual(landmarkFor(new Landscape(42), 9));
  const scenery = new JourneyScenery(land);
  while (scenery.update(1500, 0.5)) {}
  const walls = scenery.group.children[0];
  const places = scenery.landmarks;
  let longest = 0;
  for (const s of [1601, 1800, 1960, 2000, 3029, 3075, 3600]) {
    const at = performance.now();
    scenery.update(s, 0.5);
    longest = Math.max(longest, performance.now() - at);
  }
  console.info(`landmark slice worst: ${longest.toFixed(3)} ms`);
  expect(longest).toBeLessThan(16.7);
  expect(scenery.landmarks).toBe(places);
  expect(scenery.group.children[0]).toBe(walls);
  scenery.dispose();
}, 60_000);

it("warms every road detail material and yields during strip generation", () => {
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => ({ fillRect() {}, fillText() {} }) }) });
  const details = new RoadDetails(4);
  const samples = new THREE.Group(), group = new THREE.Group();
  const geometry = new THREE.PlaneGeometry(0.01, 0.01);
  details.shaderSamples(samples, geometry);
  const work = details.buildSteps(group, 960, 1080, s => ({ x: s, y: 0, z: 0, heading: 0, grade: 0, curvature: 0.01, s, halfWidth: 4.2 }), () => true);
  let slices = 0, longest = 0;
  while (true) {
    const at = performance.now();
    const result = work.next();
    longest = Math.max(longest, performance.now() - at);
    if (result.done) break;
    slices++;
  }
  console.info(`road detail slice worst: ${longest.toFixed(3)} ms`);
  expect(slices).toBeGreaterThan(3);
  expect(longest).toBeLessThan(16.7);
  for (const child of group.children as THREE.Mesh[]) expect(samples.children.some(sample => (sample as THREE.Mesh).material === child.material)).toBe(true);
  for (const child of [...samples.children, ...group.children]) {
    if (child instanceof THREE.InstancedMesh) child.dispose();
    else if (child instanceof THREE.Mesh && child.geometry !== geometry) child.geometry.dispose();
  }
  geometry.dispose(); details.dispose();
});

it("composes camera dithering with existing material hooks and shares one target uniform", () => {
  const fade = new CameraFade();
  const material = new THREE.MeshStandardMaterial();
  const hook = vi.fn();
  material.onBeforeCompile = hook;
  fade.apply(material);
  const shader = { uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
  material.onBeforeCompile(shader as Parameters<typeof material.onBeforeCompile>[0], {} as THREE.WebGLRenderer);
  expect(hook).toHaveBeenCalledOnce();
  expect(shader.uniforms).toHaveProperty("uFadeTarget", fade.target);
  expect(shader.vertexShader).toContain("instanceMatrix * fadePosition");
  expect(shader.fragmentShader).toContain("smoothstep(0.5, 3.0");
  expect(shader.fragmentShader).toContain("along < 0.95");
  expect(material.transparent).toBe(false);
  material.dispose();
});

it("allocates starter voices at load and replenishes them on completion", () => {
  const sources: { onended: (() => void) | null; start: ReturnType<typeof vi.fn>; playbackRate: { value: number } }[] = [];
  const createGain = vi.fn(() => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }));
  const createBufferSource = vi.fn(() => {
    const source = { onended: null, start: vi.fn(), stop: vi.fn(), connect: vi.fn(), disconnect: vi.fn(), playbackRate: { value: 1 } };
    sources.push(source);
    return source;
  });
  const buffer = { duration: 2 } as AudioBuffer;
  const shots = new OneShots({ createGain, createBufferSource } as unknown as AudioContext, { start: buffer, stop: buffer, shift: [buffer], crackle: [buffer], backfire: [buffer], blowoff: [buffer] }, {} as AudioNode);
  const count = createBufferSource.mock.calls.length;
  shots.play("start");
  shots.play("crackle");
  expect(createBufferSource).toHaveBeenCalledTimes(count);
  expect(createGain).toHaveBeenCalledTimes(count);
  sources[0].onended?.();
  expect(createBufferSource).toHaveBeenCalledTimes(count + 1);
  shots.play("stop");
  expect(sources[count].start).toHaveBeenCalled();
  shots.dispose();
});

it("records debug timing without growing collections", () => {
  const timings = new FrameTimings();
  timings.enabled = true;
  const sample = timings.samples.journey;
  for (let i = 0; i < 100; i++) timings.end("journey", timings.start());
  expect(timings.samples.journey).toBe(sample);
  expect(sample.count).toBe(100);
  expect(sample.maxMs).toBeGreaterThanOrEqual(0);
});

it("keeps a working context behind loading until slow shader compilation finishes", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    const { createLoadWatch } = await import("../components/cruise/loadProgress");
    let complete!: () => void;
    const work = new Promise<void>(resolve => { complete = resolve; });
    const onFail = vi.fn();
    const watch = createLoadWatch({ isLost: () => false, onFail });
    const ready = vi.fn();
    const gate = watch.wait(work).then(ready);
    await vi.advanceTimersByTimeAsync(5000);
    expect(ready).not.toHaveBeenCalled();
    complete();
    await gate;
    expect(ready).toHaveBeenCalledWith(true);
    watch.finish();
    expect(onFail).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

/** The time a fake scene gives back to move the car and draw by: unlike any the screen would come up with. */
const STEP_DT = 0.0123;
type FrameCall = "beginFrame" | "stepCar" | "draw" | "drawPaused";
/** How many times a fake scene has been asked for each part of a frame. */
const frameCalls = (scene: Record<FrameCall, { mock: { calls: unknown[] } }>) => ({
  beginFrame: scene.beginFrame.mock.calls.length, stepCar: scene.stepCar.mock.calls.length,
  draw: scene.draw.mock.calls.length, drawPaused: scene.drawPaused.mock.calls.length,
});

it("waits for compilation and a successful driving frame before completing loading", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const vehicle = vehicles[0];
  const states: unknown[] = [];
  let stateIndex = 0;
  let sceneEffect: (() => (() => void) | undefined) | undefined;
  let dispose: (() => void) | undefined;
  let finishCompilation!: () => void;
  const compilation = new Promise<void>(resolve => { finishCompilation = resolve; });
  let contextLost = false;
  const scene = {
    paused: false,
    beginFrame: vi.fn(() => STEP_DT),
    stepCar: vi.fn(),
    draw: vi.fn(),
    drawPaused: vi.fn(),
    renderer: { getContext: () => ({ isContextLost: () => contextLost }) },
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
    prepareLighting: vi.fn().mockResolvedValue(undefined),
    precompile: vi.fn(() => compilation),
    pace: vi.fn(),
    simulationDelta: (dt: number) => dt,
    syncAutoSteer: vi.fn(),
    takeImpact: vi.fn(() => null),
    bendAhead: () => [],
    takeFreshTiles: () => [],
    dispose: vi.fn(),
  };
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
    },
    useLayoutEffect: () => {},
    useSyncExternalStore: (_: unknown, snapshot: () => unknown) => snapshot(),
  }));
  vi.doMock("next/navigation", () => ({ useRouter: () => ({}) }));
  vi.doMock("../components/cruise/scene", () => ({ CruiseScene: class { constructor() { return scene; } } }));
  vi.doMock("../components/cruise/carGltf", () => ({
    hasAuthoredModel: () => true,
    loadCarModel: () => Promise.resolve(null),
  }));
  const target = new EventTarget();
  vi.stubGlobal("window", Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }) }));
  vi.stubGlobal("document", { documentElement: {}, addEventListener() {}, removeEventListener() {} });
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
  vi.spyOn(AudioEngine.prototype, "prepare").mockImplementation(() => {});
  vi.spyOn(AudioEngine.prototype, "download").mockResolvedValue(undefined);
  const audioReady = vi.spyOn(AudioEngine.prototype, "whenReady").mockResolvedValue(undefined);
  vi.spyOn(Ambience.prototype, "prepare").mockImplementation(() => {});
  try {
    const { default: CruiseView } = await import("../components/cruise/CruiseView");
    const { Children, isValidElement } = await import("react");
    const { useCruiseLoading, CruiseLoadOverlay } = await import("../components/LoadingStage");
    const { IgnitionButton } = await import("../components/IgnitionButton");
    const Render = () => {
      stateIndex = 0;
      const { controls, overlay } = useCruiseLoading();
      const view = CruiseView({ vehicle, prev: vehicle, next: vehicle, maxKmh: 300, garage: [], loadControls: controls });
      return Children.toArray([view.props.children, overlay]);
    };
    const overlay = () => Render().find(node => isValidElement(node) && node.type === CruiseLoadOverlay);
    const expectLoading = (share = 0.97) => {
      const view = overlay();
      if (!isValidElement<{ share: number }>(view)) throw new Error("Expected the loading overlay");
      expect(view.props).toMatchObject({ stage: "Preparing the first frame", out: false });
      expect(view.props.share).toBeCloseTo(share);
      expect(Math.round(view.props.share * 100)).toBeLessThan(100);
    };
    const [canvas] = Render();
    if (!isValidElement<{ ref: { current: EventTarget } }>(canvas) || canvas.type !== "canvas" || !sceneEffect) {
      throw new Error(`Expected the cruise canvas and scene effect (canvas=${String(isValidElement(canvas) && (canvas as {type?:unknown}).type)} effect=${Boolean(sceneEffect)})`);
    }
    canvas.props.ref.current = target;
    dispose = sceneEffect();
    await vi.advanceTimersByTimeAsync(0);
    refresh(performance.now());
    await vi.advanceTimersByTimeAsync(0);
    expect(scene.prepareLighting).toHaveBeenCalledBefore(audioReady);
    expect(audioReady).toHaveBeenCalledBefore(scene.precompile);

    scene.paused = true;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(queue.size).toBe(0);
    expectLoading(0.91);

    finishCompilation();
    await vi.advanceTimersByTimeAsync(0);
    expectLoading();
    const now = performance.now();
    refresh(now);
    refresh(now + 4);
    expect(frameCalls(scene)).toEqual({ beginFrame: 0, stepCar: 0, draw: 0, drawPaused: 2 });
    expectLoading();

    scene.paused = false;
    refresh(now + 6);
    expect(frameCalls(scene)).toEqual({ beginFrame: 0, stepCar: 0, draw: 0, drawPaused: 2 });
    expectLoading();

    contextLost = true;
    refresh(now + 17);
    expect(frameCalls(scene)).toEqual({ beginFrame: 1, stepCar: 1, draw: 1, drawPaused: 2 });
    expectLoading();

    contextLost = false;
    refresh(now + 34);
    expect(frameCalls(scene)).toEqual({ beginFrame: 2, stepCar: 2, draw: 2, drawPaused: 2 });
    // moved and drawn by the time the scene allowed, and any knock taken only once drawn
    expect(scene.stepCar).toHaveBeenLastCalledWith(STEP_DT, expect.anything());
    expect(scene.draw).toHaveBeenLastCalledWith(STEP_DT, expect.anything(), expect.anything());
    const order = [scene.beginFrame, scene.stepCar, scene.draw, scene.takeImpact].map(call => call.mock.invocationCallOrder.at(-1)!);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(overlay()).toMatchObject({ props: { share: 1, out: true } });
    const header = Render().find(node => isValidElement<{ children: React.ReactNode }>(node) && node.type === "header");
    if (!isValidElement<{ children: React.ReactNode }>(header)) throw new Error("Expected the cruise header");
    expect(Children.toArray(header.props.children).some(node => isValidElement(node) && node.type === IgnitionButton)).toBe(false);
    expect(Render().some(node => isValidElement<{ className?: string }>(node) && node.props.className?.includes("cruise-start"))).toBe(false);
  } finally {
    dispose?.();
    vi.doUnmock("react");
    vi.doUnmock("next/navigation");
    vi.doUnmock("../components/cruise/scene");
    vi.doUnmock("../components/cruise/carGltf");
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

it("does not complete loading after cancellation during pending compilation", async () => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const vehicle = vehicles[0];
  const states: unknown[] = [];
  let stateIndex = 0;
  let sceneEffect: (() => (() => void) | undefined) | undefined;
  let dispose: (() => void) | undefined;
  let finishCompilation!: () => void;
  const compilation = new Promise<void>(resolve => { finishCompilation = resolve; });
  const scene = {
    paused: false,
    beginFrame: vi.fn(() => STEP_DT),
    stepCar: vi.fn(),
    draw: vi.fn(),
    drawPaused: vi.fn(),
    renderer: { getContext: () => ({ isContextLost: () => false }) },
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
    prepareLighting: vi.fn().mockResolvedValue(undefined),
    precompile: vi.fn(() => compilation),
    pace: vi.fn(),
    simulationDelta: (dt: number) => dt,
    syncAutoSteer: vi.fn(),
    takeImpact: () => null,
    bendAhead: () => [],
    takeFreshTiles: () => [],
    dispose: vi.fn(),
  };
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
    },
    useLayoutEffect: () => {},
    useSyncExternalStore: (_: unknown, snapshot: () => unknown) => snapshot(),
  }));
  vi.doMock("next/navigation", () => ({ useRouter: () => ({}) }));
  vi.doMock("../components/cruise/scene", () => ({ CruiseScene: class { constructor() { return scene; } } }));
  vi.doMock("../components/cruise/carGltf", () => ({
    hasAuthoredModel: () => false,
    loadCarModel: () => Promise.resolve(null),
  }));
  const target = new EventTarget();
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
  vi.stubGlobal("window", Object.assign(new EventTarget(), { matchMedia: () => ({ matches: false }) }));
  vi.stubGlobal("document", { documentElement: {}, addEventListener() {}, removeEventListener() {} });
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
  const { AudioEngine: FreshAudioEngine } = await import("../lib/audio/AudioEngine");
  const { Ambience: FreshAmbience } = await import("../components/cruise/ambience");
  vi.spyOn(FreshAudioEngine.prototype, "prepare").mockImplementation(() => {});
  vi.spyOn(FreshAudioEngine.prototype, "download").mockResolvedValue(undefined);
  vi.spyOn(FreshAudioEngine.prototype, "whenReady").mockResolvedValue(undefined);
  vi.spyOn(FreshAmbience.prototype, "prepare").mockImplementation(() => {});
  try {
    const { default: CruiseView } = await import("../components/cruise/CruiseView");
    const { Children, isValidElement } = await import("react");
    const { useCruiseLoading, CruiseLoadOverlay } = await import("../components/LoadingStage");
    const Render = () => {
      stateIndex = 0;
      const { controls, overlay } = useCruiseLoading();
      const view = CruiseView({ vehicle, prev: vehicle, next: vehicle, maxKmh: 300, garage: [], loadControls: controls });
      return Children.toArray([view.props.children, overlay]);
    };
    const overlay = () => Render().find(node => isValidElement(node) && node.type === CruiseLoadOverlay);
    const [canvas] = Render();
    if (!isValidElement<{ ref: { current: EventTarget } }>(canvas) || canvas.type !== "canvas" || !sceneEffect) {
      throw new Error(`Expected the cruise canvas and scene effect (canvas=${String(isValidElement(canvas) && (canvas as {type?:unknown}).type)} effect=${Boolean(sceneEffect)})`);
    }
    canvas.props.ref.current = target;
    dispose = sceneEffect();
    await vi.advanceTimersByTimeAsync(0);
    refresh(performance.now());
    await vi.advanceTimersByTimeAsync(0);
    expect(scene.precompile).toHaveBeenCalledOnce();
    const view = overlay();
    if (!isValidElement<{ share: number }>(view)) throw new Error("Expected the loading overlay");
    expect(view.props).toMatchObject({ stage: "Preparing the first frame", out: false });
    expect(view.props.share).toBeCloseTo(0.91);

    dispose?.();
    dispose = undefined;
    finishCompilation();
    await vi.advanceTimersByTimeAsync(0);
    expect(queue.size).toBe(0);
    expect(frameCalls(scene)).toEqual({ beginFrame: 0, stepCar: 0, draw: 0, drawPaused: 0 });
    const after = overlay();
    if (!isValidElement<{ share: number }>(after)) throw new Error("Expected the loading overlay");
    expect(after.props).toMatchObject({ stage: "Preparing the first frame", out: false });
    expect(after.props.share).toBeCloseTo(0.91);
  } finally {
    dispose?.();
    vi.doUnmock("react");
    vi.doUnmock("next/navigation");
    vi.doUnmock("../components/cruise/scene");
    vi.doUnmock("../components/cruise/carGltf");
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

it("gives the start up, rather than releasing loading, if the graphics context stays lost", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  try {
    const { createLoadWatch, LOAD_LOST_MS } = await import("../components/cruise/loadProgress");
    const onFail = vi.fn();
    const watch = createLoadWatch({ isLost: () => true, onFail });
    const ready = vi.fn();
    const gate = watch.wait(new Promise<void>(() => {})).then(ready);
    await vi.advanceTimersByTimeAsync(LOAD_LOST_MS + 500);
    await gate;
    expect(ready).toHaveBeenCalledWith(false);
    expect(onFail).toHaveBeenCalledWith("lost");
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("keeps frame interval percentiles in a fixed ring and is inert when disabled", () => {
  const off = new FrameTimings();
  off.tick(10);
  off.tick(26);
  expect(off.intervalCount).toBe(0);
  const t = new FrameTimings();
  t.enabled = true;
  const ring = t.intervals;
  let now = 1;
  for (let i = 0; i < 1000; i++) t.tick((now += i % 100 === 99 ? 50 : 10));
  expect(t.intervals).toBe(ring);
  expect(t.percentile(0.5)).toBeCloseTo(10);
  expect(t.percentile(0.995)).toBeCloseTo(50);
  expect(t.percentile(0)).toBeCloseTo(10);
});

it("builds no new passes or targets however often the preset is switched", () => {
  const stub = stubRenderer({ depthResolves: true });
  const post = new PostPipeline(stub.asRenderer, new THREE.Scene(), new THREE.PerspectiveCamera());
  post.resize(1920, 1080, 1);
  const round = () => PRESETS.map(({ id }) => {
    post.configure(graphicsOf({ ...DEFAULTS, ...presetPatch(id) }));
    post.bloom.strength = 0.4;
    post.render(1 / 60, 0.002);
    return [...post.composer.passes, post.composer.renderTarget1, post.composer.renderTarget2, ...post.bloom.targets];
  });
  // the first pass through builds whatever each preset needs
  round();
  const settled = round();
  for (let i = 0; i < 25; i++) {
    round().forEach((held, preset) => {
      expect(held).toHaveLength(settled[preset].length);
      held.forEach((item, at) => expect(item).toBe(settled[preset][at]));
    });
  }
  post.dispose();
}, 60_000);

it("returns cancelled builds and keeps transferred tile data independent of render storage", () => {
  const gradient = { addColorStop() {} };
  const context = new Proxy({}, { get: (_, key) => key === "createLinearGradient" || key === "createRadialGradient" ? () => gradient : () => {} });
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) });
  const loader = vi.spyOn(THREE.TextureLoader.prototype, "load").mockImplementation(() => new THREE.Texture());
  const world = new World(new Landscape(42), 1);
  const inner = world as unknown as {
    far: THREE.Mesh;
    buildFarSteps(x: number, z: number): Generator;
    buildTileSteps(x: number, z: number): Generator;
    buildChunkSteps(c: number): Generator;
    buildTile(x: number, z: number): void;
    chunks: Map<number, THREE.Group>;
    updateRoad(s: number, warming: boolean): void;
    tiles: Map<string, { mesh: THREE.Mesh }>;
    tilePool: { active: number; created: number };
    roadPool: { active: number; created: number };
  };
  try {
    const roads = inner.roadPool.created, tiles = inner.tilePool.created;
    for (let i = 0; i < 3; i++) {
      const tile = inner.buildTileSteps(i, 0);
      const chunk = inner.buildChunkSteps(i);
      for (let k = 0; k < 12; k++) { tile.next(); chunk.next(); }
      expect(inner.tilePool.active).toBe(1);
      expect(inner.roadPool.active).toBe(1);
      tile.return(undefined);
      chunk.return(undefined);
      expect(inner.tilePool.active + inner.roadPool.active).toBe(0);
    }
    inner.buildTile(0, 0);
    const data = world.takeFresh()[0].data;
    structuredClone(data, { transfer: [data.cols.buffer, data.hs.buffer] });
    const geo = inner.tiles.get("0,0")!.mesh.geometry;
    expect(geo.attributes.color.array.byteLength).toBeGreaterThan(0);
    expect(geo.attributes.position.array.byteLength).toBeGreaterThan(0);
    const published = inner.far;
    const positions = published.geometry.attributes.position;
    const version = (positions as THREE.BufferAttribute).version;
    const staging = inner.buildFarSteps(2, 2);
    for (let i = 0; i < 20; i++) staging.next();
    staging.return(undefined);
    expect((positions as THREE.BufferAttribute).version).toBe(version);
    const dispose = vi.spyOn(published.geometry, "dispose");
    world.setRange(RANGES.near);
    world.setRange(RANGES.medium);
    expect(published.parent).toBe(world.group);
    expect(dispose).not.toHaveBeenCalled();
    const replacement = inner.buildFarSteps(0, 0);
    while (!replacement.next().done) { /* finish staging */ }
    expect(dispose).toHaveBeenCalledOnce();
    expect(inner.far.visible).toBe(true);
    const attributes = vi.spyOn(THREE.BufferGeometry.prototype, "setAttribute");
    const keys = vi.spyOn(inner.chunks, "keys");
    const values = vi.spyOn(inner.chunks, "values");
    try {
      for (const s of [0, 3000, 0]) inner.updateRoad(s, true);
      inner.updateRoad(1, false);
      expect(keys).not.toHaveBeenCalled();
      expect(values).not.toHaveBeenCalled();
      expect(attributes).not.toHaveBeenCalled();
    } finally {
      keys.mockRestore();
      values.mockRestore();
      attributes.mockRestore();
    }
    expect(inner.roadPool.created).toBe(roads);
    expect(inner.tilePool.created).toBe(tiles);
  } finally {
    world.dispose();
    loader.mockRestore();
  }
  expect(inner.tilePool.active + inner.roadPool.active).toBe(0);
}, 60_000);

it("reuses the scene forecast across changing weather and season switches", () => {
  const { scene, state } = sceneStub({
    world: { setSeason() {}, setLight() {} },
    atmo: { set() {}, light: { night: 0, wet: 0 }, hemi: {} },
    reflections: { setLight() {} },
    post: { bloom: { strength: 0 } },
  });
  const output = scene.weather;
  const look = { hour: 12, camera: "chase", weather: "changing" } as const;
  state.time = 600;
  state.applyLook(look, false);
  expect(scene.weather).toBe(output);
  expect(output.rain).toBeGreaterThan(0);
  state.applyLook({ ...look, season: "winter", weather: "rain" }, false);
  expect(scene.weather).toBe(output);
  expect(output.snow).toBe(1);
  expect(FIXED_WEATHER.rain.rain).toBe(1);
  state.time = 0;
  state.applyLook(look, false);
  expect(scene.weather).toBe(output);
  expect(output.snow).toBeUndefined();
  expect(output.rain).toBe(0);
});
