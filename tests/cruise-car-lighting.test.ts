import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { Atmosphere } from "../components/cruise/atmosphere";
import { carLightLevels, CarReflections } from "../components/cruise/carEnvironment";

vi.mock("three", async (original) => {
  const three = await original<typeof import("three")>();
  return {
    ...three,
    PMREMGenerator: class {
      fromScene() { return { texture: new three.Texture(), dispose() {} }; }
      dispose() {}
    },
  };
});

describe("car lighting in the world", () => {
  it("follows the scene environment even for transparent glass", () => {
    const glass = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.2, envMap: new THREE.Texture() });
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), glass));
    const reflections = new CarReflections();
    reflections.attach(root);
    reflections.setLight(55, new THREE.Color(0.6, 0.7, 1));
    expect(glass.envMap).toBeNull();
    expect(glass.envMapIntensity).toBe(1);
  });

  it("keeps side-facing paint above a sky-bounce floor through dawn, dusk and night", () => {
    const reflections = new CarReflections();
    const atmosphere = new Atmosphere({ toneMappingExposure: 1 } as THREE.WebGLRenderer);
    Object.assign(atmosphere, { flare: new THREE.Group() });
    const scene = new THREE.Scene();
    const luminance = (c: THREE.Color) => c.r * 0.2126 + c.g * 0.7152 + c.b * 0.0722;
    for (const weather of ["clear", "haze", "fog", "rain"] as const) {
      for (let hour = 0; hour < 24; hour += 0.05) {
        atmosphere.set(hour, weather, scene);
        reflections.setLight(atmosphere.light.elevation, atmosphere.hemi.color);
        // Side panels receive half the sky and half the ground, even away from the sun.
        const natural = atmosphere.hemi.intensity * (luminance(atmosphere.hemi.color) + luminance(atmosphere.hemi.groundColor)) * 0.5;
        const bounce = reflections.fill.intensity * (luminance(reflections.fill.color) + luminance(reflections.fill.groundColor)) * 0.5;
        expect(natural + bounce, `sky irradiance at ${hour.toFixed(2)} in ${weather}`).toBeGreaterThan(0.14);
      }
    }
    expect(carLightLevels(55)).toEqual({ fill: 0, reflection: 1 });
  });

  it("adds bounce only to attached car materials and keeps it when the model changes", () => {
    const reflections = new CarReflections();
    const world = new THREE.MeshStandardMaterial();
    for (const paint of [0xffffff, 0xff1212, 0x080808]) {
      const material = new THREE.MeshPhysicalMaterial({ color: paint, metalness: 0.4 });
      const root = new THREE.Mesh(new THREE.BoxGeometry(), material);
      reflections.attach(root);
      reflections.setLight(-12, new THREE.Color(0.02, 0.03, 0.1));
      expect(material.color.getHex()).toBe(paint);
      expect(material.emissive.getHex()).toBe(0);
      expect(reflections.reflection.value).toBeGreaterThan(1);
      expect(material.customProgramCacheKey()).toContain(":car-sky-bounce");
      expect(world.customProgramCacheKey()).not.toContain(":car-sky-bounce");
      reflections.setLight(55, new THREE.Color(0.6, 0.7, 1));
      expect(material.envMapIntensity).toBe(1);
    }
  });

  it("updates compiled bounce uniforms and never stacks the shading on reused materials", () => {
    const material = new THREE.MeshPhysicalMaterial();
    const root = new THREE.Mesh(new THREE.BoxGeometry(), material);
    for (let scene = 0; scene < 2; scene++) {
      const reflections = new CarReflections();
      reflections.attach(root);
      reflections.attach(root);
      const shader = { uniforms: {}, fragmentShader: "#include <lights_fragment_end>" } as Parameters<typeof material.onBeforeCompile>[0];
      material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
      expect(shader.fragmentShader.match(/irradiance \+= carBounce/g)).toHaveLength(1);
      expect(shader.fragmentShader).toContain("BRDF_GGX_Clearcoat(lampDir");
      expect(shader.uniforms.carStreetDirection).toBe(reflections.streetDirection);
      expect(shader.uniforms.carStreetStrength).toBe(reflections.streetStrength);
      expect(shader.fragmentShader).toContain("BRDF_GGX_Clearcoat(moonDir");
      expect(shader.uniforms.carMoonDirection).toBe(reflections.moonDirection);
      expect(shader.uniforms.carMoonStrength).toBe(reflections.moonStrength);
      reflections.setLight(-15, new THREE.Color(0.02, 0.03, 0.1));
      expect(shader.uniforms.carSky.value.r).toBeGreaterThan(0.2);
      reflections.setLight(55, new THREE.Color(0.6, 0.7, 1));
      expect(shader.uniforms.carSky.value.r).toBe(0);
      expect(shader.uniforms.carReflection.value).toBe(1);
    }
  });

  it("prepares only the requested environment without a live sweep through other hours", async () => {
    const set = vi.fn();
    const scene = new THREE.Scene();
    const ready = Atmosphere.prototype.warmEnvironments.call({ set } as unknown as Atmosphere, 18.5, "clear", scene);
    expect(set.mock.calls).toEqual([[18.5, "clear", scene]]);
    await ready;
  });

  it("keeps the moonlight aligned with the visible moon as the car moves", () => {
    const atmosphere = new Atmosphere({ toneMappingExposure: 1 } as THREE.WebGLRenderer);
    Object.assign(atmosphere, { flare: Object.assign(new THREE.Group(), { dispose() {} }) });
    atmosphere.set(22.5, "clear", new THREE.Scene());
    const environmentMoon = (atmosphere as unknown as { environmentMoon: THREE.Mesh<THREE.CircleGeometry, THREE.ShaderMaterial> }).environmentMoon;
    expect(environmentMoon.parent).toBe((atmosphere as unknown as { envScene: THREE.Scene }).envScene);
    expect(environmentMoon.material.uniforms.opacity.value).toBeGreaterThan(0);
    const offset = new THREE.Vector3();
    for (const focus of [new THREE.Vector3(20, 5, 10), new THREE.Vector3(-800, 50, 900)]) {
      atmosphere.follow(focus, focus);
      const light = new THREE.Vector3().subVectors(atmosphere.moon.position, atmosphere.moon.target.position);
      expect(light.y).toBeGreaterThan(0);
      if (offset.lengthSq()) expect(light.distanceTo(offset)).toBeCloseTo(0);
      offset.copy(light);
    }
    expect(atmosphere.moon.intensity).toBeGreaterThan(0);
    expect(atmosphere.moon.castShadow).toBe(false);
    atmosphere.set(12.5, "clear", new THREE.Scene());
    expect(environmentMoon.material.uniforms.opacity.value).toBe(0);
    atmosphere.dispose();
  });
});
