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
  vi.useFakeTimers();
  try {
    const { finishWarmup } = await import("../components/cruise/loadProgress");
    let complete!: () => void;
    const work = new Promise<void>(resolve => { complete = resolve; });
    const ready = vi.fn();
    const gate = finishWarmup(work, () => false, 4000).then(ready);
    await vi.advanceTimersByTimeAsync(5000);
    expect(ready).not.toHaveBeenCalled();
    complete();
    await gate;
    expect(ready).toHaveBeenCalledOnce();
    await finishWarmup(Promise.resolve(), () => false, 4000);
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("releases loading after the timeout if the graphics context is lost", async () => {
  vi.useFakeTimers();
  try {
    const { finishWarmup } = await import("../components/cruise/loadProgress");
    const ready = vi.fn();
    const gate = finishWarmup(new Promise<void>(() => {}), () => true, 4000).then(ready);
    await vi.advanceTimersByTimeAsync(4000);
    await gate;
    expect(ready).toHaveBeenCalledOnce();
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
