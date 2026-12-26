import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { CloudLayer, cloudTargetSize } from "../components/cruise/clouds";
import { REFLECTION_LAYER } from "../components/cruise/planarReflection";
import { DEFAULTS, graphicsOf, presetPatch, restoreSettings } from "../components/cruise/settings";
import { cloudCover, FIXED_WEATHER, forecast } from "../lib/cruise/forecast";
import { stubRenderer } from "./stubRenderer";

const SLOW = 60_000;
const preset = (id: string) => ({ ...DEFAULTS, ...presetPatch(id) });
const meshes = (layer: CloudLayer) => layer.group.children as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[];

function build(mode: "dome" | "layered" | "quarter" | "half", options?: Parameters<typeof stubRenderer>[0]) {
  const stub = stubRenderer(options);
  return { ...stub, layer: new CloudLayer(stub.asRenderer, mode), camera: new THREE.PerspectiveCamera(60, 2, 0.1, 9000) };
}

const drawn = (renderer: ReturnType<typeof stubRenderer>["renderer"]) =>
  (renderer.render.mock.calls.at(-1) as unknown as [THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>])[0].material;

describe("cloud cover from the weather", () => {
  it("scatters cumulus when clear and closes into a dark overcast in rain", () => {
    const clear = cloudCover(FIXED_WEATHER.clear);
    const haze = cloudCover(FIXED_WEATHER.haze);
    const rain = cloudCover(FIXED_WEATHER.rain);
    expect(clear.coverage).toBeGreaterThan(0.2);
    expect(clear.coverage).toBeLessThan(0.5);
    expect(clear.darkness).toBe(0);
    expect(haze.coverage).toBeGreaterThan(clear.coverage);
    expect(haze.density).toBeGreaterThan(clear.density);
    expect(rain.coverage).toBe(1);
    expect(rain.density).toBe(1);
    expect(rain.darkness).toBeGreaterThan(0.7);
  });

  it("builds cover as changing weather closes in, and writes into the object it is given", () => {
    const out = cloudCover(FIXED_WEATHER.clear);
    let last = 0;
    for (let t = 0; t <= 520; t += 40) {
      expect(cloudCover(forecast(5, t), out)).toBe(out);
      expect(out.coverage).toBeGreaterThanOrEqual(last);
      last = out.coverage;
    }
    expect(last).toBeGreaterThan(0.9);
  });
});

describe("cloud quality by preset", () => {
  it("steps from a static dome to a half-size raymarch", () => {
    expect(["low", "medium", "high", "ultra"].map((id) => graphicsOf(preset(id)).cloudTier)).toEqual(["dome", "layered", "quarter", "half"]);
    expect(graphicsOf(restoreSettings({ clouds: false })).clouds).toBe(false);
  });

  it.each(["dome", "layered"] as const)("draws the %s as one mesh, seen in mirrors, with no raymarch", (mode) => {
    const { layer, renderer, camera } = build(mode);
    layer.render(camera);
    expect(renderer.render).not.toHaveBeenCalled();
    expect(layer.targets).toHaveLength(0);
    expect(meshes(layer)).toHaveLength(1);
    expect(meshes(layer)[0].layers.isEnabled(0)).toBe(true);
    expect(meshes(layer)[0].layers.isEnabled(REFLECTION_LAYER)).toBe(true);
    layer.dispose();
  }, SLOW);

  it("falls back to the flat layer without float targets", () => {
    const { layer } = build("half", { floatTargets: false });
    expect(layer.mode).toBe("layered");
    layer.dispose();
  }, SLOW);
});

describe("raymarched clouds", () => {
  it("sizes a quarter or a half of the frame, never less than a pixel", () => {
    const out = new THREE.Vector2();
    expect(cloudTargetSize(1920, 1080, "quarter", out).toArray()).toEqual([480, 270]);
    expect(cloudTargetSize(1920, 1080, "half", out).toArray()).toEqual([960, 540]);
    expect(cloudTargetSize(1, 1, "quarter", out).toArray()).toEqual([1, 1]);
  });

  it("follows the drawing buffer, keeps history between frames and drops it on a resize or a jump", () => {
    const { layer, renderer, draws, camera } = build("quarter");
    renderer.setSize(800, 400);
    const blends: number[] = [];
    const march = () => {
      layer.render(camera);
      blends.push(drawn(renderer).uniforms.uBlend.value);
    };
    march();
    march();
    expect(layer.targets.map((t) => [t.width, t.height])).toEqual([[200, 100], [200, 100]]);
    expect(draws[0]).not.toBe(draws[1]);
    expect(renderer.getRenderTarget()).toBeNull();
    renderer.setSize(1200, 600);
    march();
    expect(layer.targets.map((t) => [t.width, t.height])).toEqual([[300, 150], [300, 150]]);
    march();
    camera.position.x += 500;
    march();
    expect(blends.map((blend) => blend === 1)).toEqual([true, false, true, false, true]);
    layer.dispose();
  }, SLOW);

  it("keeps the mirror's stand-in off the main view and the raymarch off the mirror", () => {
    const { layer } = build("half");
    const [sky, mirror] = meshes(layer);
    expect(sky.layers.isEnabled(REFLECTION_LAYER)).toBe(false);
    expect(mirror.layers.isEnabled(0)).toBe(false);
    expect(mirror.layers.isEnabled(REFLECTION_LAYER)).toBe(true);
    layer.dispose();
  }, SLOW);

  it("closes into overcast without a hard threshold in any cloud shader", () => {
    const shaders: string[] = [];
    for (const mode of ["dome", "layered", "half"] as const) {
      const { layer, renderer, camera } = build(mode);
      layer.render(camera);
      shaders.push(...meshes(layer).map((mesh) => mesh.material.fragmentShader));
      if (mode === "half") shaders.push(drawn(renderer).fragmentShader);
      layer.dispose();
    }
    expect(shaders).toHaveLength(5);
    for (const shader of shaders) expect(shader).not.toMatch(/\bstep\(/);
  }, SLOW);

  it("frees its targets, textures and materials when the preset changes", () => {
    const { layer, renderer, camera } = build("half");
    layer.render(camera);
    const march = drawn(renderer);
    const owned = [march, march.uniforms.uShape.value, march.uniforms.uBlue.value, ...layer.targets, ...meshes(layer).map((m) => m.material)];
    const freed = vi.fn();
    for (const resource of owned) resource.addEventListener("dispose", freed);
    layer.setMode("half");
    expect(freed).not.toHaveBeenCalled();
    layer.setMode("dome");
    expect(freed).toHaveBeenCalledTimes(owned.length);
    expect(layer.targets).toHaveLength(0);
    expect(meshes(layer)).toHaveLength(1);
    layer.setMode("off");
    expect(meshes(layer)).toHaveLength(0);
    layer.dispose();
  }, SLOW);
});
