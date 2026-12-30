import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { Atmosphere, environmentKey, sunElevation } from "../components/cruise/atmosphere";
import { EnvWatch } from "../components/cruise/envWatch";
import { weatherAt } from "../lib/cruise/forecast";

function harness() {
  const mainTarget = new THREE.WebGLRenderTarget(640, 480);
  let target = mainTarget;
  const draws: unknown[] = [];
  const renderer = {
    autoClear: true,
    xr: { enabled: true },
    toneMapping: THREE.ACESFilmicToneMapping,
    toneMappingExposure: 1,
    state: { buffers: { depth: { getReversed: () => false } } },
    getClearColor: (out: THREE.Color) => out.setHex(0x123456),
    getRenderTarget: () => target,
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    setRenderTarget: (next: THREE.WebGLRenderTarget) => { target = next; },
    compile() {},
    render(object: THREE.Scene | THREE.Mesh, camera: THREE.Camera) {
      const state = [target.viewport.toArray(), camera.quaternion.toArray(), renderer.toneMapping, renderer.autoClear];
      if (object instanceof THREE.Scene) {
        const [sky, ground, moon] = object.children as [
          THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>,
          THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>,
          THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>,
        ];
        const u = sky.material.uniforms;
        draws.push([state, u.sunPosition.value.toArray(), u.turbidity.value, u.rayleigh.value, u.mieCoefficient.value,
          u.mieDirectionalG.value, ground.material.color.toArray(), moon.position.toArray(), moon.quaternion.toArray(),
          moon.material.uniforms.opacity.value, moon.material.uniforms.phase.value]);
      } else if (object.material instanceof THREE.ShaderMaterial) {
        const u = object.material.uniforms;
        draws.push([state, u.samples.value, [...u.weights.value], u.latitudinal.value,
          u.dTheta.value, u.mipInt.value, u.poleAxis.value.toArray()]);
      } else if (object.material instanceof THREE.MeshBasicMaterial) {
        draws.push([state, object.material.color.toArray()]);
      }
    },
  };
  const atmosphere = new Atmosphere(renderer as unknown as THREE.WebGLRenderer);
  Object.assign(atmosphere, { flare: Object.assign(new THREE.Group(), { dispose() {} }) });
  atmosphere.envWatch = new EnvWatch();
  const scene = new THREE.Scene();
  return { atmosphere, scene, draws, renderer, mainTarget };
}

describe("reflection prewarm", () => {
  it("finishes a night refresh in bounded slices even without spare frames", () => {
    const { atmosphere, scene, draws } = harness();
    const start = performance.now();
    atmosphere.set(12, "clear", scene, "summer");
    const day = scene.environment;
    draws.length = 0;
    atmosphere.set(0, "rain", scene, "summer");
    atmosphere.refresh(scene, start + 4800, 0, false);
    atmosphere.refresh(scene, start + 5300, 0, false);
    expect(draws).toHaveLength(0);
    for (let frame = 0; frame < 30; frame++) {
      const before = draws.length;
      atmosphere.refresh(scene, start + 6000 + frame * 33, 0, false);
      expect(draws.length - before).toBeLessThanOrEqual(2);
      if (frame < 6) expect(scene.environment).toBe(day);
    }
    expect(scene.environment).not.toBe(day);
    expect(scene.environment).toBeInstanceOf(THREE.Texture);
    atmosphere.dispose();
  }, 60_000);

  it("prepares the same capture and convolution in slices and promotes only a complete matching sky", () => {
    const warm = harness();
    const cold = harness();
    const hour = 5;
    const weather = "changing";
    const season = "winter";
    const forecast = weatherAt(weather, 42, 260, season);
    const elevation = sunElevation(hour, season);
    const key = environmentKey(elevation, weather, forecast.cloud, season, hour, forecast.rain);

    warm.atmosphere.set(3, "clear", warm.scene, season);
    warm.draws.length = 0;
    const live = warm.scene.environment;
    const light = warm.atmosphere.light.elevation;
    const exposure = warm.renderer.toneMappingExposure;
    expect(warm.atmosphere.beginPrewarm(key, hour, elevation, forecast.cloud, season, forecast.rain, Infinity)).toBe(true);
    expect(warm.draws).toHaveLength(2);
    for (let slice = 0; slice < 20; slice++) {
      const start = warm.draws.length;
      warm.atmosphere.stepPrewarm();
      expect(warm.draws.length - start).toBeLessThanOrEqual(2);
      expect(warm.renderer.getRenderTarget()).toBe(warm.mainTarget);
      expect(warm.renderer.autoClear).toBe(true);
      expect(warm.renderer.xr.enabled).toBe(true);
      expect(warm.scene.environment).toBe(live);
      expect(warm.atmosphere.light.elevation).toBe(light);
      expect(warm.renderer.toneMappingExposure).toBe(exposure);
    }
    cold.atmosphere.set(hour, weather, cold.scene, season, forecast);
    expect(warm.draws).toEqual(cold.draws);

    warm.atmosphere.set(hour, weather, warm.scene, season, forecast);
    const now = performance.now() + 6000;
    warm.atmosphere.refresh(warm.scene, now, 0);
    expect(warm.scene.environment).toBe(live);
    warm.atmosphere.refresh(warm.scene, now + 200, 0);
    expect(warm.draws).toEqual(cold.draws);
    expect(warm.scene.environment).not.toBe(live);
    expect(warm.atmosphere.envWatch?.hits).toBe(1);

    const complete = warm.scene.environment;
    warm.atmosphere.set(10, "rain", warm.scene, season);
    warm.atmosphere.refresh(warm.scene, now + 400, 0);
    warm.atmosphere.refresh(warm.scene, now + 5000, 0);
    expect(warm.draws).toEqual(cold.draws);
    warm.atmosphere.refresh(warm.scene, now + 5300, 0);
    expect(warm.draws.length).toBe(cold.draws.length + 2);
    warm.atmosphere.set(12, "clear", warm.scene, season);
    warm.atmosphere.refresh(warm.scene, now + 5310, 0);
    expect(warm.scene.environment).toBe(complete);
    for (let i = 0; i < 24; i++) warm.atmosphere.refresh(warm.scene, now + 5500 + i * 16, 0);
    expect(warm.scene.environment).not.toBe(complete);
    warm.atmosphere.dispose();
    cold.atmosphere.dispose();
  }, 60_000);

  it("lights the clouds of a sky captured ahead for its own hour, not the current one", () => {
    const season = "winter";
    const forecast = weatherAt("changing", 42, 260, season);
    const names = ["uSunColor", "uAmbient", "uHorizon", "uSunDir", "uLining"] as const;
    // the cloud dome is the one thing in the captured scene that knows about cloud cover
    const cloudLight = (atmosphere: Atmosphere) => {
      const { envScene } = atmosphere as unknown as { envScene: THREE.Scene };
      const meshes = envScene.children as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>[];
      const u = meshes.find((mesh) => mesh.material.uniforms?.uCoverage)!.material.uniforms;
      return names.map((name) => structuredClone(u[name].value));
    };

    for (const hour of [6.5, 12, 23]) {
      const ahead = harness();
      const live = harness();
      ahead.atmosphere.set(hour === 12 ? 23 : 12, "clear", ahead.scene, season);
      ahead.atmosphere.beginPrewarm(1, hour, sunElevation(hour, season), forecast.cloud, season, forecast.rain, Infinity);
      live.atmosphere.set(hour, "changing", live.scene, season, forecast);
      expect(cloudLight(ahead.atmosphere)).toEqual(cloudLight(live.atmosphere));
      ahead.atmosphere.dispose();
      live.atmosphere.dispose();
    }
  }, 60_000);

  it("discards a cancelled capture and can start the same sky again", () => {
    const h = harness();
    h.atmosphere.set(3, "clear", h.scene, "summer");
    const live = h.scene.environment;
    const hour = 5;
    const weather = "changing";
    const season = "winter";
    const forecast = weatherAt(weather, 42, 260, season);
    const elevation = sunElevation(hour, season);
    const key = environmentKey(elevation, weather, forecast.cloud, season, hour, forecast.rain);

    expect(h.atmosphere.beginPrewarm(key, hour, elevation, forecast.cloud, season, forecast.rain, Infinity)).toBe(true);
    h.atmosphere.stepPrewarm();
    const mid = h.draws.length;
    expect(mid).toBeGreaterThan(0);
    h.atmosphere.cancelPrewarm();
    h.atmosphere.stepPrewarm();
    expect(h.draws.length).toBe(mid);
    expect(h.scene.environment).toBe(live);

    expect(h.atmosphere.beginPrewarm(key, hour, elevation, forecast.cloud, season, forecast.rain, Infinity)).toBe(true);
    expect(h.draws.length).toBeGreaterThan(mid);
    for (let slice = 0; slice < 20; slice++) h.atmosphere.stepPrewarm();
    h.atmosphere.set(hour, weather, h.scene, season, forecast);
    const now = performance.now() + 6000;
    h.atmosphere.refresh(h.scene, now, 0);
    expect(h.scene.environment).toBe(live);
    h.atmosphere.refresh(h.scene, now + 200, 0);
    expect(h.scene.environment).not.toBe(live);
    h.atmosphere.dispose();
  }, 60_000);
});
