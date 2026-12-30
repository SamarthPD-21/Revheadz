import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { applyPlanar, PlanarReflection, PlanarUniforms, REFLECTION_LAYER, type PlanarView } from "../components/cruise/planarReflection";
import { RoadReflection, WET_SKY_FILL, WET_SKY_FLOOR, WET_SKY_SHARE, wetSkyColor } from "../components/cruise/roadReflection";
import { skyLevel } from "../lib/cruise/environmentPolicy";
import { DEFAULTS, graphicsOf, presetPatch, restoreSettings } from "../components/cruise/settings";
import { chooseReceiver, fitRoadPlane, mirrorCamera, MIRROR_OVERSCAN, obliqueClip, reflectDirection, reflectPoint, ReflectionSchedule } from "../lib/cruise/reflectionPlane";
import { rightOf, surfaceY, type RoadPoint } from "../lib/cruise/road";

const tilted = () => new THREE.Plane(new THREE.Vector3(0.1, 1, -0.05).normalize(), -2);

/** Samples of a road of constant bend, grade and bank. */
function road({ curvature = 0, grade = 0, bank = 0, crest = 0 } = {}): RoadPoint[] {
  return [-12, 0, 12, 24].map((s) => {
    const heading = s * curvature;
    return {
      x: curvature ? Math.sin(heading) / curvature : s,
      z: curvature ? (1 - Math.cos(heading)) / curvature : 0,
      y: 5 + grade * s - crest * s * s,
      heading, curvature, grade: grade - 2 * crest * s, bank, halfWidth: 4.2,
    };
  });
}

describe("reflection geometry", () => {
  it("mirrors points and directions across the plane and back, leaving the plane itself fixed", () => {
    const water = new THREE.Plane(new THREE.Vector3(0, 1, 0), -3);
    expect(reflectPoint(water, new THREE.Vector3(2, 8, 4), new THREE.Vector3()).toArray()).toEqual([2, -2, 4]);
    expect(reflectDirection(water, new THREE.Vector3(1, -1, 0), new THREE.Vector3()).toArray()).toEqual([1, 1, 0]);

    const plane = tilted();
    const on = plane.projectPoint(new THREE.Vector3(7, 9, -3), new THREE.Vector3());
    expect(reflectPoint(plane, on, new THREE.Vector3()).distanceTo(on)).toBeLessThan(1e-9);
    const p = new THREE.Vector3(-4, 11, 6);
    const there = reflectPoint(plane, p, new THREE.Vector3());
    expect(plane.distanceToPoint(there)).toBeCloseTo(-plane.distanceToPoint(p));
    expect(reflectPoint(plane, there, new THREE.Vector3()).distanceTo(p)).toBeLessThan(1e-9);
  });

  it("mirrors the camera so a point on the plane lands where the main camera sees it, flipped left to right", () => {
    const plane = tilted();
    const camera = new THREE.PerspectiveCamera(60, 1.6, 0.1, 9000);
    camera.position.set(3, 8, 5);
    camera.lookAt(20, 2, -4);
    camera.updateMatrixWorld();
    const mirror = mirrorCamera(plane, camera, new THREE.PerspectiveCamera());
    expect(mirror.position.distanceTo(reflectPoint(plane, camera.position, new THREE.Vector3()))).toBeLessThan(1e-9);
    const forward = reflectDirection(plane, camera.getWorldDirection(new THREE.Vector3()), new THREE.Vector3());
    expect(mirror.getWorldDirection(new THREE.Vector3()).distanceTo(forward)).toBeLessThan(1e-9);
    const on = plane.projectPoint(new THREE.Vector3(15, 3, 1), new THREE.Vector3());
    const main = on.clone().project(camera), seen = on.clone().project(mirror);
    expect(seen.x).toBeCloseTo(-main.x / MIRROR_OVERSCAN, 6);
    expect(seen.y).toBeCloseTo(main.y / MIRROR_OVERSCAN, 6);
    // the whole screen, edges included, lands inside where the picture is shown at full strength
    expect(0.5 - 0.5 / MIRROR_OVERSCAN).toBeGreaterThanOrEqual(0.08);
  });

  it("clips everything under the plane with its near plane and keeps what is above", () => {
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    const camera = new THREE.PerspectiveCamera(60, 1.6, 0.1, 9000);
    camera.position.set(0, 4, 0);
    camera.lookAt(20, 0, 0);
    camera.updateMatrixWorld();
    const mirror = mirrorCamera(plane, camera, new THREE.PerspectiveCamera());
    const clip = (y: number) => new THREE.Vector4(20, y, 1, 1).applyMatrix4(mirror.matrixWorldInverse).applyMatrix4(mirror.projectionMatrix);
    for (const above of [0.5, 3, 30]) expect(clip(above).z).toBeGreaterThan(-clip(above).w);
    for (const below of [-0.5, -3, -30]) expect(clip(below).z).toBeLessThan(-clip(below).w);

    const projection = camera.projectionMatrix.clone();
    obliqueClip(projection, new THREE.Vector4(0, 0, -1, -5));
    const at = new THREE.Vector4(0, 0, -5, 1).applyMatrix4(projection);
    expect(at.z).toBeCloseTo(-at.w);
  });
});

describe("road plane fitting", () => {
  it("fits a banked, graded straight exactly", () => {
    const samples = road({ grade: 0.04, bank: 0.05 });
    const plane = new THREE.Plane();
    expect(fitRoadPlane(samples, plane)).toBeCloseTo(1);
    expect(plane.normal.y).toBeGreaterThan(0.99);
    for (const p of samples) {
      const [rx, rz] = rightOf(p.heading);
      for (const d of [-4.2, 0, 4.2]) expect(Math.abs(plane.distanceToPoint(new THREE.Vector3(p.x + rx * d, surfaceY(p, d), p.z + rz * d)))).toBeLessThan(0.005);
    }
  });

  it("gives up on crests, sharp bends and steep grades", () => {
    const plane = new THREE.Plane();
    expect(fitRoadPlane(road({ crest: 0.002 }), plane)).toBe(0);
    expect(fitRoadPlane(road({ curvature: 1 / 80, bank: 0.05 }), plane)).toBe(0);
    expect(fitRoadPlane(road({ grade: 0.1 }), plane)).toBe(0);
  });
});

describe("receiver choice and cadence", () => {
  it("prefers a wet, planar road, then visible water, then nothing", () => {
    expect(chooseReceiver(0.9, 1, true)).toBe("road");
    expect(chooseReceiver(0.55, 1, true)).toBe("water");
    expect(chooseReceiver(0.9, 0, true)).toBe("water");
    expect(chooseReceiver(0.9, 0, false)).toBeNull();
    expect(chooseReceiver(0, 1, false)).toBeNull();
  });

  const pose = (x: number, turn = 0) => new Float64Array([x, 2, 0, 0, Math.sin(turn / 2), 0, Math.cos(turn / 2)]);

  it("captures at most every second frame while moving", () => {
    const schedule = new ReflectionSchedule(7);
    expect([0, 1, 2, 3, 4].map((i) => schedule.due("water", pose(i * 0.3)))).toEqual([true, false, true, false, true]);
  });

  it("holds a still picture, refreshing it only now and then", () => {
    const schedule = new ReflectionSchedule(7);
    const captures = Array.from({ length: 80 }, () => schedule.due("water", pose(0))).filter(Boolean).length;
    expect(captures).toBeGreaterThan(1);
    expect(captures).toBeLessThan(5);
  });

  it("recaptures at once on a jump, a turn, a change of receiver or after being dry", () => {
    const schedule = new ReflectionSchedule(7);
    expect(schedule.due("water", pose(0))).toBe(true);
    expect(schedule.due("water", pose(500))).toBe(true);
    expect(schedule.due("water", pose(500, 1.5))).toBe(true);
    expect(schedule.due("road", pose(500, 1.5))).toBe(true);
    expect(schedule.due(null, pose(500, 1.5))).toBe(false);
    expect(schedule.due("road", pose(500, 1.5))).toBe(true);
  });
});

function setup() {
  let target: THREE.WebGLRenderTarget | null = null;
  const viewport = new THREE.Vector4(1, 2, 3, 4), scissor = new THREE.Vector4(5, 6, 7, 8);
  let scissorTest = true, clearAlpha = 0.5;
  const clearColor = new THREE.Color(0x123456);
  const renderer = {
    autoClear: false,
    shadowMap: { needsUpdate: true },
    getDrawingBufferSize: (v: THREE.Vector2) => v.set(1280, 720),
    getRenderTarget: () => target,
    setRenderTarget: (next: THREE.WebGLRenderTarget | null) => { target = next; },
    getViewport: (v: THREE.Vector4) => v.copy(viewport),
    setViewport: (v: THREE.Vector4) => { viewport.copy(v); },
    getScissor: (v: THREE.Vector4) => v.copy(scissor),
    setScissor: (v: THREE.Vector4) => { scissor.copy(v); },
    getScissorTest: () => scissorTest,
    setScissorTest: (on: boolean) => { scissorTest = on; },
    getClearColor: (c: THREE.Color) => c.copy(clearColor),
    getClearAlpha: () => clearAlpha,
    setClearColor: (c: THREE.Color | number, a: number) => { clearColor.set(c as THREE.Color); clearAlpha = a; },
    render: vi.fn<(scene: THREE.Scene, camera: THREE.PerspectiveCamera) => void>(),
  };
  const uniforms = new PlanarUniforms();
  const reflection = new PlanarReflection(renderer as unknown as THREE.WebGLRenderer, uniforms, 4);
  const scene = new THREE.Scene();
  const light = new THREE.DirectionalLight();
  scene.add(light);
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 9000);
  camera.position.set(0, 9, 0);
  camera.lookAt(30, 5, 0);
  camera.updateMatrixWorld();
  const view: PlanarView = {
    road: { at: (s: number, out: RoadPoint) => Object.assign(out, { x: s, y: 5, z: 0, heading: 0, curvature: 0, grade: 0, bank: 0, halfWidth: 4.2 }) },
    underwater: () => false,
    bridge: () => false,
    s: 0,
    car: new THREE.Vector3(0, 5, 0),
    wet: 1,
    signature: 0,
  };
  const state = () => ({ target, viewport: viewport.toArray(), scissor: scissor.toArray(), scissorTest, clearColor: clearColor.getHex(), clearAlpha, autoClear: renderer.autoClear, shadows: renderer.shadowMap.needsUpdate, layers: camera.layers.mask });
  return { renderer, uniforms, reflection, scene, light, camera, view, state };
}

describe("planar capture", () => {
  it("draws only the reflection layer at half size, with no shadow redraw, and puts everything back", () => {
    const { renderer, uniforms, reflection, scene, light, camera, view, state } = setup();
    const before = state();
    let seen: unknown;
    renderer.render.mockImplementation((_, mirror) => {
      const target = renderer.getRenderTarget()!;
      seen = [mirror.layers.mask, renderer.shadowMap.needsUpdate, target.width, target.height, target.depthBuffer, target.texture.type, target.samples > 0, Math.round(mirror.position.y)];
    });
    reflection.update(scene, camera, view);
    expect(seen).toEqual([1 << REFLECTION_LAYER, false, 640, 360, true, THREE.HalfFloatType, true, 1]);
    expect(state()).toEqual(before);
    expect(light.layers.isEnabled(REFLECTION_LAYER)).toBe(true);
    expect(uniforms.strength.value.toArray()).toEqual([0, 1]);
    reflection.dispose();
  });

  it("shows no reflection under pressure and redraws at once on recovery", () => {
    const { uniforms, reflection, scene, camera, view } = setup();
    reflection.update(scene, camera, view);
    expect(uniforms.strength.value.toArray()).toEqual([0, 1]);
    // a moving car must never be shown against a picture taken where it used to be
    for (let i = 0; i < 8; i++) {
      camera.position.x += 1;
      view.car.x += 1;
      view.s += 1;
      reflection.update(scene, camera, view, true);
      expect(uniforms.strength.value.toArray()).toEqual([0, 0]);
    }
    expect(reflection.captures).toBe(1);
    reflection.update(scene, camera, view);
    expect(reflection.captures).toBe(2);
    expect(uniforms.strength.value.toArray()).toEqual([0, 1]);
    view.bridge = () => true;
    view.underwater = () => true;
    reflection.update(scene, camera, view, true);
    expect(reflection.captures).toBe(2);
    expect(uniforms.strength.value.toArray()).toEqual([0, 0]);
    reflection.update(scene, camera, view);
    expect(reflection.captures).toBe(3);
    expect(uniforms.strength.value.toArray()).toEqual([1, 0]);
    reflection.dispose();
  });

  it("puts the renderer back and shows no reflection when the draw throws", () => {
    const { renderer, uniforms, reflection, scene, camera, view, state } = setup();
    const before = state();
    renderer.render.mockImplementation(() => { throw new Error("lost"); });
    expect(() => reflection.update(scene, camera, view)).toThrow("lost");
    expect(state()).toEqual(before);
    expect(uniforms.strength.value.toArray()).toEqual([0, 0]);
  });

  it("draws nothing on a dry road with no water, and drops the old picture at once", () => {
    const { renderer, uniforms, reflection, scene, camera, view } = setup();
    reflection.update(scene, camera, view);
    view.wet = 0;
    reflection.update(scene, camera, view);
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(uniforms.strength.value.toArray()).toEqual([0, 0]);
  });

  it("turns to the water when the road is a bridge, and shows nothing once switched off", () => {
    const { renderer, uniforms, reflection, scene, camera, view } = setup();
    view.bridge = () => true;
    view.underwater = () => true;
    reflection.update(scene, camera, view);
    expect(uniforms.strength.value.toArray()).toEqual([1, 0]);
    expect(uniforms.map.value?.generateMipmaps).toBe(true);
    expect(uniforms.map.value?.minFilter).toBe(THREE.LinearMipmapLinearFilter);
    expect(uniforms.plane.value.y).toBe(1);
    expect(uniforms.plane.value.w).toBeCloseTo(0);
    reflection.off();
    expect(uniforms.strength.value.toArray()).toEqual([0, 0]);
    expect(renderer.render).toHaveBeenCalledTimes(1);
  });
});

describe("planar capture without HDR targets", () => {
  it("never draws or shows a reflection", () => {
    const { renderer, scene, camera, view } = setup();
    const uniforms = new PlanarUniforms();
    const reflection = new PlanarReflection(renderer as unknown as THREE.WebGLRenderer, uniforms, 0);
    reflection.update(scene, camera, view);
    expect(renderer.render).not.toHaveBeenCalled();
    expect(uniforms.map.value).toBeNull();
    expect(uniforms.strength.value.toArray()).toEqual([0, 0]);
    reflection.dispose();
  });
});

describe("receiver shaders", () => {
  const compile = (material: THREE.Material) => {
    const shader = { uniforms: {} as Record<string, unknown>, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader };
    material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
    return shader;
  };

  it("adds the reflection to indirect light and keeps the road's beam and tail pools", () => {
    const uniforms = new PlanarUniforms();
    const material = new THREE.MeshStandardMaterial();
    new RoadReflection().apply(material, 3, new THREE.Texture());
    applyPlanar(material, uniforms, "road");
    const shader = compile(material);
    expect(shader.uniforms.uPlanarMap).toBe(uniforms.map);
    expect(shader.uniforms.uPlanarStrength).toBe(uniforms.strength);
    expect(shader.uniforms.uTailPool).toBeDefined();
    expect(shader.fragmentShader).toContain("uPlanarStrength.y");
    const wetSky = shader.fragmentShader.indexOf("radiance *= mix(1.0, wetLimit");
    expect(wetSky).toBeGreaterThan(0);
    expect(shader.fragmentShader.indexOf("radiance = mix(radiance, min(planarSample")).toBeGreaterThan(wetSky);
    expect(shader.fragmentShader).toContain("roadRetroreflection");
    expect(shader.vertexShader).toContain("vPlanarWorld =");
    expect(material.customProgramCacheKey()).toContain("planar:road");
  });

  it("keeps a neutral grey sheen on a wet road by day and none of it at night", () => {
    const blueHorizon = new THREE.Color(0.26, 0.31, 0.39);
    const day = wetSkyColor(blueHorizon, 30, new THREE.Color());
    expect(day.g).toBeGreaterThan(0.29);
    // much greyer than the horizon it comes from
    expect(day.b - day.r).toBeLessThan((blueHorizon.b - blueHorizon.r) * 0.3);
    const bright = wetSkyColor(new THREE.Color(0.8, 0.8, 0.8), 30, new THREE.Color());
    expect(bright.g).toBeCloseTo(WET_SKY_FLOOR.limit);
    expect(wetSkyColor(blueHorizon, -10, new THREE.Color()).getHex()).toBe(0);
    expect(WET_SKY_FLOOR.grazing).toBeGreaterThan(WET_SKY_FLOOR.near);
  });

  it("keeps the grey floor strong enough to read as wet without turning the road white", () => {
    // the road returns only a small part of what goes in: well below these it reads dry, at 3.5 and 6 white
    expect(WET_SKY_FLOOR.near).toBeGreaterThanOrEqual(1.4);
    expect(WET_SKY_FLOOR.near).toBeLessThanOrEqual(2.2);
    expect(WET_SKY_FLOOR.grazing).toBeGreaterThanOrEqual(2);
    expect(WET_SKY_FLOOR.grazing).toBeLessThanOrEqual(3.2);
  });

  it("bounds the captured sky to the sky overhead, over the grey floor and before the road mirror", () => {
    const road = new THREE.MeshStandardMaterial();
    new RoadReflection().apply(road, 3, new THREE.Texture());
    applyPlanar(road, new PlanarUniforms(), "road");
    const { fragmentShader } = compile(road);
    expect(WET_SKY_SHARE.near).toBeGreaterThan(0);
    expect(WET_SKY_SHARE.grazing).toBeGreaterThan(WET_SKY_SHARE.near);
    expect(WET_SKY_SHARE.grazing).toBeLessThan(1);
    expect(WET_SKY_FILL).toBeCloseTo(skyLevel(40));
    // the mirrored sky is limited to what is overhead, with the capture's own strength divided out
    expect(fragmentShader).toContain("float wetOverhead = luminance(iblIrradiance) * RECIPROCAL_PI;");
    expect(fragmentShader).toContain("float wetLimit = min(1.0, wetOverhead / max(luminance(radiance), 0.0001));");
    expect(fragmentShader.indexOf("float wetOverhead")).toBeLessThan(fragmentShader.indexOf("iblIrradiance *="));
    // the bound and then the floor are the only changes to the sky term besides the mirror
    const bound = "radiance *= mix(1.0, wetLimit * wetShare / max(envMapIntensity, 0.001), uRoadWet);";
    const floor = "radiance = mix(radiance, max(radiance, wetGrey), uRoadWet);";
    const writes = fragmentShader.match(/\bradiance\s*[*+]?=[^;]*;/g) ?? [];
    expect(writes.filter((line) => !line.includes("planar"))).toEqual([bound, floor]);
    expect(fragmentShader).toContain("uniform vec3 uRoadSky;");
    expect(fragmentShader.indexOf("float planarWeight")).toBeGreaterThan(fragmentShader.indexOf(floor));
    const reflector = new THREE.MeshStandardMaterial();
    new RoadReflection().apply(reflector, 6);
    expect(compile(reflector).fragmentShader).not.toContain("wetGrazing");
  });

  it("keeps following a cache key that changes after it is applied", () => {
    const material = new THREE.MeshStandardMaterial();
    let detail = true;
    material.customProgramCacheKey = () => `surface:${detail}`;
    applyPlanar(material, new PlanarUniforms(), "road");
    expect(material.customProgramCacheKey()).toBe("surface:true:planar:road");
    detail = false;
    expect(material.customProgramCacheKey()).toBe("surface:false:planar:road");
  });

  it("filters the distorted footprint on the mean water plane with its own strength", () => {
    const material = new THREE.MeshStandardMaterial();
    applyPlanar(material, new PlanarUniforms(), "water");
    const { fragmentShader } = compile(material);
    expect(fragmentShader).toContain("uPlanarStrength.x");
    expect(fragmentShader).toContain("uPlanarMatrix * vec4(basePoint, 1.0)");
    expect(fragmentShader).toContain("vec2(0.06, verticalLimit)");
    expect(fragmentShader).toContain("dFdx(pixels)");
    expect(fragmentShader).toContain("textureLod(uPlanarMap");
    expect(fragmentShader).not.toContain("planarSpread");
  });
});

describe("planar setting", () => {
  const preset = (id: string) => ({ ...DEFAULTS, ...presetPatch(id) });

  it("asks for the mirror on High and Ultra Auto, and old saves default to Auto", () => {
    expect(["low", "medium", "high", "ultra"].map((id) => graphicsOf(preset(id)).planarReflections)).toEqual([false, false, true, true]);
    expect(graphicsOf({ ...preset("high"), planarReflections: "off" }).planarReflections).toBe(false);
    expect(graphicsOf({ ...preset("ultra"), planarReflections: "off" }).planarReflections).toBe(false);
    expect(restoreSettings({ distance: "extreme" }).planarReflections).toBe("auto");
  });
});
