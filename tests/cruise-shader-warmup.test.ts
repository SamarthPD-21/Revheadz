import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { World } from "../components/cruise/world";
import { CruiseScene } from "../components/cruise/scene";
import { Landscape } from "../lib/cruise/terrain";

describe("shader warm-up", () => {
  let world: World;

  beforeAll(() => {
    const context = new Proxy({ createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }) }, {
      get: (target, key) => key in target ? target[key as keyof typeof target] : () => {},
    });
    vi.stubGlobal("document", { createElement: () => ({ width: 0, height: 0, getContext: () => context }) });
    vi.spyOn(THREE.TextureLoader.prototype, "load").mockImplementation(() => new THREE.Texture());
    world = new World(new Landscape(21), 1);
  }, 60_000);

  afterAll(() => {
    world?.dispose();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("samples the streamed scenery and its custom shadow variants without drawing instances", () => {
    const samples = world.shaderSamples();
    try {
      for (const kind of ["pine", "broad", "bush", "rock"]) {
        const batch = world.group.getObjectByName(kind) as THREE.InstancedMesh;
        const sample = samples.group.children.find((child): child is THREE.InstancedMesh =>
          child instanceof THREE.InstancedMesh && child.material === batch.material);
        expect(sample).toBeDefined();
        expect(sample!.geometry).toBe(batch.geometry);
        expect(sample!.instanceColor?.itemSize).toBe(batch.instanceColor?.itemSize);
        expect((sample!.material as THREE.Material).customProgramCacheKey()).toMatch(/:scenery:false$/);
        expect(sample!.visible).toBe(true);
        expect(sample!.frustumCulled).toBe(false);
        expect(sample!.count).toBe(0);
        expect(sample!.castShadow).toBe(batch.castShadow);
        expect(sample!.customDepthMaterial).toBe(batch.customDepthMaterial);
      }
      expect(samples.group.children.some((child) =>
        child instanceof THREE.Mesh && !(child instanceof THREE.InstancedMesh)
        && child.castShadow && !child.frustumCulled && child.customDepthMaterial === undefined)).toBe(true);
    } finally {
      samples.dispose();
    }
  });

  it("renders a shadow pass while precompiling so those depth programs link before play", async () => {
    const atRender: boolean[] = [];
    const shadow = { needsUpdate: false };
    const renderer = {
      shadowMap: { needsUpdate: false },
      info: { programs: [] },
      getRenderTarget: vi.fn(() => null),
      setRenderTarget: vi.fn(),
      compileAsync: vi.fn().mockResolvedValue(undefined),
    };
    const composer = {
      renderTarget1: {},
      renderTarget2: {},
      readBuffer: {},
      writeBuffer: {},
      render: vi.fn(() => {
        atRender.push(renderer.shadowMap.needsUpdate && shadow.needsUpdate);
        renderer.shadowMap.needsUpdate = shadow.needsUpdate = false;
      }),
    };
    const samples = { group: new THREE.Group(), dispose: vi.fn() };
    const baseline = vi.fn(() => expect(atRender).toEqual([true, true]));
    const scene = Object.assign(Object.create(CruiseScene.prototype), {
      renderer,
      composer,
      camera: new THREE.PerspectiveCamera(),
      carRoot: { position: new THREE.Vector3() },
      scene: { add: vi.fn(), remove: vi.fn() },
      atmo: { sun: { shadow }, warmFlare: vi.fn(() => { renderer.shadowMap.needsUpdate = false; }) },
      beamLight: { parent: null },
      timings: { start: vi.fn(() => 0), end: vi.fn() },
      world: {
        prepareTextures: vi.fn().mockResolvedValue(undefined),
        shaderSamples: vi.fn(() => samples),
      },
      programWatch: { baseline },
      setBeamActive: vi.fn(),
    });
    await (scene as CruiseScene).precompile();
    expect(atRender).toEqual([true, true]);
    expect(renderer.compileAsync).toHaveBeenCalledTimes(2);
    expect(baseline).toHaveBeenCalledOnce();
    expect(samples.dispose).toHaveBeenCalledOnce();
  });
});
