import * as THREE from "three";
import { expect, it, vi } from "vitest";
import { environmentKey } from "../components/cruise/atmosphere";
import { CarReflections } from "../components/cruise/carEnvironment";
import { CloudLayer } from "../components/cruise/clouds";
import { EnvironmentCache, EnvironmentFilter, targetBytes } from "../components/cruise/environmentFilter";
import { capturePolicy, carSkyMirror, COAT_F0, HIGH_SUN_SHARE, OVERCAST_FILL, RefreshGate, skyLevel } from "../lib/cruise/environmentPolicy";

it("quantizes sun and storm inputs without aliasing morning and evening", () => {
  const key = (hour: number, rain = 0, phase = 0) => environmentKey(20, "changing", 0.7, "summer", hour, rain, phase);
  expect(key(8)).toBe(key(8.001, 0.01));
  expect(key(8)).not.toBe(key(17));
  expect(key(8)).not.toBe(key(8, 0.6));
  expect(key(8)).not.toBe(key(8, 0, 1));
});

it("debounces small excursions and respects the preset interval", () => {
  const gate = new RefreshGate();
  gate.last = 0;
  expect(Object.values(capturePolicy).map(p => p.interval)).toEqual([8000, 5000, 3000, 2000]);
  expect(gate.due(1, 4000, 5000)).toBe(false);
  expect(gate.due(2, 4999, 5000)).toBe(false);
  expect(gate.due(1, 5001, 5000)).toBe(false);
  expect(gate.due(1, 5151, 5000)).toBe(true);
});

it("keeps the same cloud inputs across faces while the live sky moves", () => {
  const layer = new CloudLayer({} as THREE.WebGLRenderer);
  const scene = new THREE.Scene();
  const direction = new THREE.Vector3(0, 1, 0);
  layer.follow(direction, 10);
  layer.freezeCapture(scene, direction, { coverage: 0.4, density: 0.5, darkness: 0.1 });
  const u = (scene.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material.uniforms;
  const wind = u.uWind.value.clone();
  for (let i = 0; i < 6; i++) {
    direction.x++;
    layer.follow(direction, 20 + i);
    expect(u.uWind.value).toEqual(wind);
    expect(u.uOrigin.value.x).toBe(0);
    expect(u.uSunDir.value.x).toBe(0);
  }
  layer.dispose();
}, 60_000);

it("accounts for atlas padding and depth, recycling only inactive targets", () => {
  const target = () => new THREE.WebGLRenderTarget(336, 256, { type: THREE.HalfFloatType });
  const a = target(), b = target();
  expect(targetBytes(a)).toBe(336 * 256 * 12);
  const cache = new EnvironmentCache(2 * targetBytes(a));
  cache.publish(1, a);
  cache.publish(2, b);
  expect(cache.recycle(64)).toBe(a);
  expect(cache.has(2)).toBe(true);
  cache.publish(3, a);
  const dispose = vi.spyOn(b, "dispose");
  cache.publish(4, target());
  expect(dispose).toHaveBeenCalledOnce();
  cache.dispose();
});

it("does not double count or evict when the same target is published again", () => {
  const target = () => new THREE.WebGLRenderTarget(336, 256, { type: THREE.HalfFloatType });
  const a = target(), b = target();
  const cache = new EnvironmentCache(2 * targetBytes(a));
  cache.publish(1, a);
  cache.publish(2, b);
  const dispose = vi.spyOn(a, "dispose");
  cache.publish(2, b);
  expect(dispose).not.toHaveBeenCalled();
  expect(cache.has(1)).toBe(true);
  expect(cache.recycle(64)).toBe(a);
  expect(cache.has(2)).toBe(true);
  cache.dispose();
});

it("falls back to public filtering at the requested resolution", () => {
  const filter = new EnvironmentFilter({ compile() {} } as unknown as THREE.WebGLRenderer);
  const fromScene = vi.fn(() => new THREE.WebGLRenderTarget());
  Object.assign(filter, { generator: { fromScene, dispose() {} } });
  const scene = new THREE.Scene();
  filter.size = 64;
  expect(filter.begin(scene)).toBe(false);
  filter.generate(scene).dispose();
  expect(fromScene).toHaveBeenCalledWith(scene, 0, 1, 2000, { size: 64 });
  filter.dispose();
});

it("shows the sky at its own brightness in the car's lacquer around sunrise", () => {
  for (const elevation of [-2, 0, 5]) {
    const mirror = carSkyMirror(elevation);
    expect(mirror.gain * skyLevel(elevation)).toBeCloseTo(1);
    expect(mirror.f0).toBeCloseTo(COAT_F0.lowSun);
  }
});

it("eases the lacquer reflection under a high sun so paint keeps its colour", () => {
  for (const elevation of [20, 45, 70]) {
    const mirror = carSkyMirror(elevation);
    expect(mirror.gain * skyLevel(elevation)).toBeCloseTo(HIGH_SUN_SHARE);
    expect(mirror.f0).toBeCloseTo(COAT_F0.plain);
  }
});

it("adds environment fill only under a dark daytime sky", () => {
  expect(skyLevel(40, 0.1)).toBeCloseTo(skyLevel(40));
  expect(skyLevel(40, 0.7)).toBeCloseTo(skyLevel(40) * (1 + OVERCAST_FILL));
  expect(skyLevel(-12, 0.7)).toBeCloseTo(skyLevel(-12));
  // the fill does not stack on the car's own mirror gain
  expect(carSkyMirror(40, 0.7).gain).toBe(1);
});

it("leaves the night reflection alone and changes without a jump", () => {
  expect(carSkyMirror(-12)).toEqual({ gain: 1, f0: COAT_F0.plain });
  let last = carSkyMirror(-12).gain;
  for (let elevation = -12; elevation <= 30; elevation += 0.1) {
    const { gain } = carSkyMirror(elevation);
    expect(gain).toBeGreaterThanOrEqual(1);
    expect(gain).toBeLessThan(7);
    expect(Math.abs(gain - last)).toBeLessThan(0.3);
    last = gain;
  }
});

it("writes the lacquer mirror into the object it is given", () => {
  const out = { gain: 0, f0: 0 };
  expect(carSkyMirror(30, 0, out)).toBe(out);
  expect(out).toEqual(carSkyMirror(30));
});

it("feeds the car shader the sky gain for coat and polished surfaces", () => {
  const reflections = new CarReflections();
  const material = new THREE.MeshPhysicalMaterial();
  reflections.attach(new THREE.Mesh(new THREE.BoxGeometry(), material));
  const shader = { uniforms: {} as Record<string, THREE.IUniform>, vertexShader: "", fragmentShader: "#include <lights_fragment_end>" };
  material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
  reflections.setLight(30, new THREE.Color(0.6, 0.7, 1));
  expect(shader.uniforms.carSkyGain.value).toBeCloseTo(carSkyMirror(30).gain);
  expect(shader.uniforms.carCoatF0.value).toBeCloseTo(COAT_F0.plain);
  expect(shader.fragmentShader).toContain("clearcoatRadiance *= carMirror;");
  // the sky bounce keeps its sheen on top of the mirrored sky, whatever the coat reflects
  expect(shader.fragmentShader).toContain("radiance += carBounce * 0.35;");
  expect(shader.fragmentShader).toContain("clearcoatRadiance += carBounce * (0.0140 / carCoatF0);");
  expect(shader.fragmentShader).toContain("smoothstep(0.08, 0.2, material.roughness)");
});
