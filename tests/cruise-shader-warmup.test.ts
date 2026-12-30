import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { World } from "../components/cruise/world";
import { CruiseScene } from "../components/cruise/scene";
import { PostPipeline } from "../components/cruise/postPipeline";
import { sceneStub } from "./sceneStub";
import { Landscape } from "../lib/cruise/terrain";
import { DepthConsumers } from "../lib/cruise/depthConsumers";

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

  it("never draws a barrier material both plain and instanced, which re-resolves its program every frame", () => {
    // the lake crossing on road seed 4242: decks, piers, posts and rails together
    const crossing = new World(new Landscape(4242), 1);
    const at = new Landscape(4242).road.at(3460, { x: 0, y: 0, z: 0, heading: 0, curvature: 0, grade: 0 });
    for (let i = 0, left = 1; left > 0 && i < 4000; i++) left = crossing.warmStep(at.x, at.z, 3460, 50);
    const uses = new Map<THREE.Material, Set<string>>();
    const names = new Set<string>();
    crossing.group.traverse((o) => {
      if (!(o instanceof THREE.Mesh) || !/barrier|bridge|posts/.test(o.name)) return;
      names.add(o.name);
      const material = o.material as THREE.Material;
      if (!uses.has(material)) uses.set(material, new Set());
      uses.get(material)!.add(o instanceof THREE.InstancedMesh ? "instanced" : "plain");
    });
    expect([...names]).toEqual(expect.arrayContaining(["steel barrier", "barrier posts", "bridge deck"]));
    expect([...uses.values()].filter((kinds) => kinds.size > 1)).toEqual([]);
    crossing.dispose();
  }, 60_000);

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
        expect((sample!.material as THREE.Material).customProgramCacheKey()).toMatch(/:scenery:false:true:(?:true|false)$/);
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

  it("offers both headlight states and the streamed scenery to a late compile, then puts the scene back", () => {
    const beamLight = new THREE.SpotLight();
    const root = new THREE.Scene();
    const samples = { group: new THREE.Group(), dispose: vi.fn() };
    const { state } = sceneStub({
      scene: root,
      beamLight,
      carRoot: new THREE.Group(),
      world: { shaderSamples: () => samples },
    });
    const seen: boolean[][] = [];
    const hook = state as unknown as { shaderVariants(compile: () => void): void };
    hook.shaderVariants(() => seen.push([beamLight.parent === root, samples.group.parent === root]));
    expect(seen).toEqual([[true, true], [false, true]]);
    expect(beamLight.parent).toBeNull();
    expect(root.children).toHaveLength(0);
    expect(samples.dispose).toHaveBeenCalledOnce();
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
      passes: [],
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
      post: Object.assign(Object.create(PostPipeline.prototype), {
        renderer, composer, samples: 4, glowAllowed: true, scattering: [], bloom: { enabled: false }, depth: new DepthConsumers(),
        output: { uniforms: { amount: { value: 0 }, glow: { value: 0 }, scatter: { value: 0 }, tScatter: { value: null }, tDepth: { value: null }, mist: { value: 0 } } },
      }),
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
    expect(renderer.compileAsync).toHaveBeenCalledTimes(4);
    expect(baseline).toHaveBeenCalledOnce();
    expect(samples.dispose).toHaveBeenCalledOnce();
  });
});
