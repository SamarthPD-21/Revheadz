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
  it("prepares the same capture and convolution in slices and promotes only an exact match", () => {
    const warm = harness();
    const cold = harness();
    const hour = 5;
    const weather = "changing";
    const season = "winter";
    const forecast = weatherAt(weather, 42, 260, season);
    const elevation = sunElevation(hour, season);
    const key = environmentKey(elevation, weather, forecast.cloud, season);

    for (const h of [warm, cold]) {
      h.atmosphere.set(3, "clear", h.scene, season);
      h.draws.length = 0;
    }
    const live = warm.scene.environment;
    const light = warm.atmosphere.light.elevation;
    const exposure = warm.renderer.toneMappingExposure;
    expect(warm.atmosphere.beginPrewarm(key, hour, elevation, forecast.cloud, season)).toBe(true);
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
    expect(warm.draws).toEqual(cold.draws);
    expect(warm.scene.environment).not.toBe(live);
    expect(warm.atmosphere.envWatch?.hits).toBe(1);

    const laterHour = 10;
    const laterElevation = sunElevation(laterHour, season);
    const laterKey = environmentKey(laterElevation, weather, forecast.cloud, season);
    expect(environmentKey(sunElevation(laterHour + 0.01, season), weather, forecast.cloud, season)).toBe(laterKey);
    warm.atmosphere.beginPrewarm(laterKey, laterHour, laterElevation, forecast.cloud, season);
    for (let slice = 0; slice < 20; slice++) warm.atmosphere.stepPrewarm();

    warm.draws.length = cold.draws.length = 0;
    for (const h of [warm, cold]) h.atmosphere.set(laterHour + 0.01, weather, h.scene, season, forecast);
    expect(warm.draws).toEqual(cold.draws);
    expect(warm.draws.length).toBeGreaterThan(0);
    expect(warm.atmosphere.envWatch?.misses.map(miss => miss.key)).toContain(laterKey);
    warm.atmosphere.dispose();
    cold.atmosphere.dispose();
  });
});
