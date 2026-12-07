import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { rearRoadLight } from "../components/cruise/carLighting";
import { Atmosphere } from "../components/cruise/atmosphere";
import { carLightLevels, CarReflections } from "../components/cruise/carEnvironment";

vi.mock("three", async (original) => {
  const three = await original<typeof import("three")>();
  return {
    ...three,
    PMREMGenerator: class {
      fromScene() { return { texture: new three.Texture(), dispose() {} }; }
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

  it("casts a soft red rear beam that follows the brake lens without a shadow pass", () => {
    const body = new THREE.Group();
    const tail = new THREE.MeshStandardMaterial({ emissiveIntensity: 0.05 });
    const light = rearRoadLight(body, tail, new THREE.Vector3(0, 0.5, 0));
    expect(light.intensity).toBe(0);
    tail.emissiveIntensity = 1.75;
    const running = light.intensity;
    tail.emissiveIntensity += 3.2;
    expect(light.intensity).toBeGreaterThan(running * 2);
    expect(light.penumbra).toBe(1);
    expect(light.castShadow).toBe(false);
    body.position.set(10, 2, 5);
    body.rotation.y = Math.PI / 2;
    body.updateMatrixWorld(true);
    const origin = light.getWorldPosition(new THREE.Vector3());
    const target = light.target.getWorldPosition(new THREE.Vector3());
    expect(target.y).toBeLessThan(origin.y);
    expect(target.z).toBeGreaterThan(origin.z);
  });
});
