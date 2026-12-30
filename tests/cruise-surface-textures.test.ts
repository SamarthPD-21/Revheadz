import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { barrierMaterial } from "../components/cruise/barrierMaterials";
import { RoadReflection } from "../components/cruise/roadReflection";
import { SurfaceDetail, detailTier } from "../components/cruise/surfaceTextures";
import { World, RANGES } from "../components/cruise/world";
import { DEFAULTS, graphicsOf, PRESETS } from "../components/cruise/settings";
import { Landscape } from "../lib/cruise/terrain";
import {
  DETAIL_KINDS, buildDetail, buildGround, buildRoadAlbedo, periodicNoise, projectionWeights, reliefStrength,
  SURFACE_TIERS, surfaceFade, surfaceRoughness, surfaceTier, surfaceWeights, unpackNormal, type DetailKind,
} from "../lib/cruise/surfaceNoise";

function drain<T>(work: Generator<void, T>): T {
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}

const compile = (material: THREE.Material) => {
  const shader = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader: "#include <common>\n#include <begin_vertex>\n#include <project_vertex>",
    fragmentShader: "#include <common>\n#include <map_fragment>\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <normal_fragment_maps>\n#include <emissivemap_fragment>",
  };
  material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, undefined as never);
  return shader;
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("periodic surface noise", () => {
  it("repeats at its period and is set by the seed", () => {
    const noise = periodicNoise(5);
    expect(noise(0.4, 1.7, 8, 16)).toBeCloseTo(noise(8.4, 17.7, 8, 16), 10);
    expect(noise(0.4, 1.7, 8, 16)).not.toBe(periodicNoise(6)(0.4, 1.7, 8, 16));
  });

  it.each(DETAIL_KINDS)("makes deterministic %s pixels with unit normals and bounded roughness", (kind: DetailKind) => {
    const data = drain(buildDetail(kind, 64, 128));
    expect(data).toEqual(drain(buildDetail(kind, 64, 128)));
    expect(data.length).toBe(64 * 128 * 4);
    let tilted = 0;
    const n: [number, number, number] = [0, 0, 0];
    for (let k = 0; k < data.length; k += 4) {
      unpackNormal(data[k], data[k + 1], n);
      expect(Math.hypot(...n)).toBeCloseTo(1, 5);
      expect(n[2]).toBeGreaterThan(0.5);
      if (Math.abs(n[0]) + Math.abs(n[1]) > 0.04) tilted++;
      const rough = data[k + 2] / 255;
      expect(rough).toBeGreaterThanOrEqual(0.3);
      expect(rough).toBeLessThanOrEqual(0.99);
    }
    expect(tilted).toBeGreaterThan(100);
  });

  it.each(DETAIL_KINDS)("has no seam in the %s gradients across the repeat", (kind: DetailKind) => {
    const w = 64, h = 128;
    const data = drain(buildDetail(kind, w, h));
    const step = (a: number, b: number) => {
      let sum = 0;
      for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) sum += Math.abs(data[(a * w + x) * 4 + c] - data[(b * w + x) * 4 + c]);
      return sum / (w * 3);
    };
    let inside = 0;
    for (let y = 0; y < h - 1; y++) inside = Math.max(inside, step(y, y + 1));
    expect(step(h - 1, 0)).toBeLessThanOrEqual(inside * 1.1);
  });

  it("bakes wear into an albedo that matches the detail: polished tracks are darker and smoother", () => {
    const w = 128, h = 256;
    const albedo = drain(buildRoadAlbedo(w, h));
    const detail = drain(buildDetail("road", w, h));
    expect(albedo).toEqual(drain(buildRoadAlbedo(w, h)));
    const mean = (data: ArrayLike<number>, u: number, c: number, row: (y: number) => number) => {
      let sum = 0;
      for (let y = 0; y < h; y++) for (let x = -2; x <= 2; x++) sum += data[(row(y) * w + Math.floor(u * w) + x) * 4 + c];
      return sum / (h * 5);
    };
    const same = (y: number) => y;
    expect(mean(albedo, 0.23, 0, same)).toBeLessThan(mean(albedo, 0.5, 0, same) - 3);
    expect(mean(detail, 0.23, 2, same)).toBeLessThan(mean(detail, 0.5, 2, same) - 10);
    expect(mean(albedo, 0.03, 0, same)).toBeGreaterThan(mean(albedo, 0.5, 0, same) + 15);
    let contrast = 0;
    for (let y = 1; y < h; y++) contrast += Math.abs(albedo[y * w * 4 + 16] - albedo[(y - 1) * w * 4 + 16]);
    expect(contrast / (h - 1)).toBeGreaterThan(20);
  });
});

// these build whole texture sets, which is slow on a busy machine
describe("surface detail textures", { timeout: 60_000 }, () => {
  const ready = (tier: 0 | 1 | 2) => {
    const surface = new SurfaceDetail(8);
    surface.setTier(tier);
    surface.step(Infinity);
    return surface;
  };

  it("maps view distance to a detail tier", () => {
    expect(detailTier(RANGES.near.ring)).toBe(0);
    expect(detailTier(RANGES.medium.ring)).toBe(1);
    expect(detailTier(RANGES.far.ring)).toBe(2);
    expect(detailTier(RANGES.extreme.ring)).toBe(2);
  });

  it("uses linear mipmapped data textures sized by tier, within the memory budget", () => {
    for (const [tier, road, prop, ground] of [[1, 256, 128, 256], [2, 512, 256, 512]] as const) {
      const surface = ready(tier);
      const textures = surface.textures() as THREE.DataTexture[];
      expect(textures).toHaveLength(6);
      expect([textures[5].image.width, textures[5].image.height, textures[5].wrapS]).toEqual([ground, ground, THREE.RepeatWrapping]);
      expect(surface.ground.value).toBe(textures[5]);
      expect([textures[0].image.width, textures[0].image.height]).toEqual([road, road * 2]);
      for (const t of textures) {
        expect(t.colorSpace).toBe(THREE.NoColorSpace);
        expect(t.generateMipmaps).toBe(true);
        expect(t.minFilter).toBe(THREE.LinearMipmapLinearFilter);
        expect(t.magFilter).toBe(THREE.LinearFilter);
        expect(t.wrapT).toBe(THREE.RepeatWrapping);
      }
      expect(textures[0].wrapS).toBe(THREE.ClampToEdgeWrapping);
      expect(textures[0].anisotropy).toBe(8);
      for (const t of textures.slice(1, 5)) expect([t.image.width, t.image.height, t.wrapS]).toEqual([prop, prop, THREE.RepeatWrapping]);
      expect(textures.reduce((sum, t) => sum + (t.image.width * t.image.height * 4 * 4) / 3, 0)).toBeLessThan(6 * 1024 * 1024);
      surface.dispose();
    }
    const low = ready(0);
    expect(low.textures()).toHaveLength(0);
    low.dispose();
  });

  it("builds in slices and frees the old maps when the tier changes", () => {
    const surface = new SurfaceDetail(4);
    expect(surface.pending).toBeGreaterThan(10);
    const before = surface.pending;
    surface.step(0);
    expect(surface.pending).toBeLessThan(before);
    surface.step(Infinity);
    expect(surface.pending).toBe(0);
    const old = surface.textures();
    const freed = old.map((t) => vi.spyOn(t, "dispose"));
    surface.setTier(2);
    surface.step(0);
    expect(freed[0]).not.toHaveBeenCalled();
    surface.step(Infinity);
    for (const spy of freed) expect(spy).toHaveBeenCalledTimes(1);
    const next = surface.textures().map((t) => vi.spyOn(t, "dispose"));
    surface.setTier(0);
    for (const spy of next) expect(spy).toHaveBeenCalledTimes(1);
    surface.dispose();
  });

  it("applies road detail before wetness, keeps markings clean and composes with reflections", () => {
    const surface = ready(1);
    const material = new THREE.MeshStandardMaterial();
    material.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nfloat puddle = 1.0; roughnessFactor = mix(roughnessFactor, 0.09, puddle);");
    };
    new RoadReflection().apply(material, 3, new THREE.Texture());
    const markings = new THREE.Texture();
    surface.apply(material, "road", { markings });
    const shader = compile(material);
    const src = shader.fragmentShader;
    expect(src.indexOf("textureGrad(uSurfaceDetail")).toBeGreaterThan(0);
    expect(src.indexOf("roughnessFactor * grain")).toBeGreaterThan(0);
    expect(src.indexOf("roughnessFactor * grain")).toBeLessThan(src.indexOf("0.09, puddle"));
    expect(src.match(/textureGrad\(uSurfaceDetail/g)).toHaveLength(1);
    // paint comes from the marking mask, not from how bright the lit or wet surface is
    expect(shader.uniforms.uSurfaceMarkings.value).toBe(markings);
    expect(src).toContain("float roadPaint = smoothstep(0.0, 0.08, texture2D(uSurfaceMarkings, vMapUv).r);");
    expect(src).not.toContain("diffuseColor.g");
    // any paint coverage removes both the roughness detail and the micro-normal
    expect(src).toContain("float detailKeep = (1.0 - roadPaint)");
    expect(src).toContain("mix(roughnessFactor, roughnessFactor * grain / 0.88, detailKeep)");
    expect(src).toMatch(/vec2 bent = \(roadDetail\.rg \* 2\.0 - 1\.0\) \* \(detailKeep/);
    expect(src).toContain("sqrt(max(0.0, 1.0 - dot(");
    expect(src).toContain("uRetroPower");
    expect(shader.uniforms.uSurfaceDetail.value).toBe(surface.textures()[0]);

    const on = material.customProgramCacheKey();
    expect(on).toContain("road-reflection");
    const version = material.version;
    surface.setTier(0);
    expect(material.version).toBeGreaterThan(version);
    expect(material.customProgramCacheKey()).not.toBe(on);
    expect(compile(material).fragmentShader).not.toContain("uSurfaceDetail");
    surface.dispose();
    material.dispose();
  });

  it("adds the prop detail on top of the barrier hooks", () => {
    const surface = ready(1);
    const timber = barrierMaterial(true, surface);
    const src = compile(timber).fragmentShader;
    expect(src).toContain("barrierHash");
    expect(src).toContain("uSurfaceDetail");
    expect(timber.customProgramCacheKey()).toContain("barrier:true");
    surface.dispose();
  });

  it("gives the shoulder kerb the concrete maps, and keeps its colour without them", () => {
    const surface = ready(1);
    const road = new THREE.MeshStandardMaterial();
    surface.apply(road, "road");
    const shader = compile(road);
    const src = shader.fragmentShader;
    expect(shader.uniforms.uSurfaceKerb.value).toBe(surface.textures()[1]);
    expect(shader.vertexShader).toContain("vKerb = kerbBlend;");
    expect(src).toContain("textureGrad(uSurfaceKerb, kerbUv");
    expect(src).toContain("float grain = mix(mix(roadDetail.b, kerbDetail.b, kerb), cobbleDetail.b, cobble);");
    expect(src).toMatch(/vec2 bent = \(kerbDetail\.rg \* 2\.0 - 1\.0\) \* \(kerb \*/);
    surface.setTier(0);
    const low = compile(road);
    expect(low.fragmentShader).toContain("float kerb = vKerb *");
    for (const variant of [low, shader]) {
      expect(variant.vertexShader).toContain("vBank = bankBlend;");
      expect(variant.fragmentShader).toContain("float bank = vBank *");
      expect(variant.fragmentShader).toContain("fwidth(bankAlong)");
      expect(variant.uniforms.uBankSeason.value).toBe(1);
    }
    expect(low.fragmentShader).not.toContain("texture");
    expect(low.uniforms.uSurfaceKerb).toBeUndefined();
    surface.dispose();
  });
});

describe("world surface textures", () => {
  type Rect = [number, number, number, number];
  /** Every canvas the world makes, with its white paint in texture coordinates. */
  const stubCanvases = () => {
    const canvases: { width: number; height: number; paint: Rect[] }[] = [];
    const gradient = { addColorStop() {} };
    vi.stubGlobal("document", { createElement: () => {
      const canvas = { width: 0, height: 0, paint: [] as Rect[] };
      let fill = "";
      const context = new Proxy({}, {
        set: (_, key, value) => { if (key === "fillStyle") fill = String(value); return true; },
        get: (_, key) => {
          if (key === "createLinearGradient" || key === "createRadialGradient") return () => gradient;
          if (key !== "fillRect") return () => {};
          return (x: number, y: number, w: number, h: number) => {
            if (fill === "#fff" || fill.startsWith("rgba(235,235,228")) canvas.paint.push([x / canvas.width, y / canvas.height, w / canvas.width, h / canvas.height]);
          };
        },
      });
      canvases.push(canvas);
      return Object.assign(canvas, { getContext: () => context });
    } });
    vi.spyOn(THREE.TextureLoader.prototype, "load").mockImplementation(() => new THREE.Texture());
    return canvases;
  };
  type Inner = { surfaceDetail: SurfaceDetail; roadMat: THREE.MeshStandardMaterial; highwayMat: THREE.MeshStandardMaterial; roadMatSolid: THREE.MeshStandardMaterial; buildChunk(c: number): THREE.Group };

  it("builds them during the warm-up, shares one road map and disposes it", () => {
    stubCanvases();
    const world = new World(new Landscape(7), 4);
    const inner = world as unknown as Inner;
    inner.surfaceDetail.step(Infinity);
    const maps = [inner.roadMat, inner.roadMatSolid, inner.highwayMat].map((m) => compile(m).uniforms.uSurfaceDetail.value);
    expect(new Set(maps).size).toBe(1);
    const freed = vi.spyOn(maps[0] as THREE.Texture, "dispose");
    world.dispose();
    expect(freed).toHaveBeenCalledTimes(1);
  }, 60_000);

  it("isolates each road's markings with a mask that covers exactly its own paint", () => {
    stubCanvases();
    const world = new World(new Landscape(7), 4);
    const inner = world as unknown as Inner;
    const masks = [inner.roadMat, inner.roadMatSolid, inner.highwayMat].map((material) => {
      const mask = compile(material).uniforms.uSurfaceMarkings.value as THREE.CanvasTexture;
      const painted = (material.map!.image as { paint: Rect[] }).paint;
      expect(painted.length).toBeGreaterThanOrEqual(3);
      expect((mask.image as { paint: Rect[] }).paint).toEqual(painted);
      return mask;
    });
    expect(new Set(masks).size).toBe(3);
    world.dispose();
  }, 60_000);

  it("eases the concrete kerb in along the highway without a step between chunks", () => {
    stubCanvases();
    const world = new World(new Landscape(7), 4);
    const inner = world as unknown as Inner;
    const rows: number[] = [];
    let previous: number | undefined;
    // 100 m chunks across the 600 m taper from 11 km
    for (let c = 109; c <= 117; c++) {
      const chunk = inner.buildChunk(c);
      const geometry = (chunk.children[0] as THREE.Mesh).geometry;
      const kerb = geometry.getAttribute("kerbBlend");
      const cols = kerb.count / 51;
      if (previous !== undefined) expect(kerb.getX(0)).toBe(previous);
      for (let i = previous === undefined ? 0 : 1; i <= 50; i++) rows.push(kerb.getX(i * cols));
      previous = kerb.getX(50 * cols);
      chunk.traverse((o) => { if (o instanceof THREE.Mesh) o.geometry.dispose(); });
    }
    expect(rows[0]).toBe(0);
    expect(rows.at(-1)).toBe(1);
    for (let i = 1; i < rows.length; i++) {
      expect(rows[i]).toBeGreaterThanOrEqual(rows[i - 1]);
      expect(rows[i] - rows[i - 1]).toBeLessThan(0.01);
    }
    world.dispose();
  }, 60_000);
});

const sum = (v: readonly number[]) => v.reduce((a, b) => a + b, 0);
const STEPS = [0, 0.25, 0.5, 0.75, 1];

describe("packed ground surface tile", () => {
  it("wraps without a seam and keeps unit-length micro normals", () => {
    const n = 128, data = drain(buildGround(n));
    expect(data.length).toBe(n * n * 4);
    for (let channel = 0; channel < 3; channel++) {
      let seam = 0, inside = 0;
      for (let i = 0; i < n; i++) {
        const at = (x: number, y: number) => data[(y * n + x) * 4 + channel];
        seam += Math.abs(at(0, i) - at(n - 1, i)) + Math.abs(at(i, 0) - at(i, n - 1));
        inside += Math.abs(at(64, i) - at(63, i)) + Math.abs(at(i, 64) - at(i, 63));
      }
      expect(seam).toBeLessThan(inside * 1.5);
      expect(inside).toBeGreaterThan(0);
    }
    for (let k = 0; k < data.length; k += 4) {
      expect(Math.hypot(data[k] / 127.5 - 1, data[k + 1] / 127.5 - 1)).toBeLessThanOrEqual(1.01);
    }
  });

  it("is deterministic and stays inside the texture memory allowance", () => {
    expect(drain(buildGround(64))).toEqual(drain(buildGround(64)));
    const largest = Math.max(...Object.values(SURFACE_TIERS).map((t) => t.size));
    expect((largest * largest * 4 * 4) / 3).toBeLessThanOrEqual(2 * 1024 * 1024);
  });
});

describe("surface response", () => {
  it("picks a tier from how far out the world is built", () => {
    expect([3, 4, 5, 7].map(surfaceTier)).toEqual(["low", "medium", "high", "ultra"]);
    expect(SURFACE_TIERS.low).toEqual({ size: 0, reach: 0 });
    expect(SURFACE_TIERS.medium).toEqual({ size: 256, reach: 45 });
    expect(SURFACE_TIERS.high).toEqual({ size: 512, reach: 80 });
    expect(SURFACE_TIERS.ultra).toEqual({ size: 512, reach: 120 });
  });

  it("splits the ground into soil, grass and rock that always add to one", () => {
    for (const stone of STEPS) for (const green of STEPS) for (const verge of STEPS) {
      const w = surfaceWeights(stone, green, verge);
      expect(sum(w)).toBeCloseTo(1);
      for (const v of w) expect(v).toBeGreaterThanOrEqual(0);
    }
  });

  it("keeps the slope projection finite for any normal", () => {
    for (const n of [[0, 1, 0], [1, 0, 0], [0, 0, -1], [0.7, 0.1, 0.7], [0, 0, 0]] as const) {
      const w = projectionWeights(n[0], n[1], n[2]);
      for (const v of w) expect(Number.isFinite(v)).toBe(true);
      if (n.some(Boolean)) expect(sum(w)).toBeCloseTo(1);
    }
  });

  it("fades the relief out smoothly before its reach", () => {
    expect(surfaceFade(0, 45)).toBe(1);
    expect(surfaceFade(45, 45)).toBe(0);
    expect(surfaceFade(300, 45)).toBe(0);
    let last = 1;
    for (let d = 0; d <= 45; d += 0.5) {
      const f = surfaceFade(d, 45);
      expect(f).toBeLessThanOrEqual(last);
      expect(last - f).toBeLessThan(0.05);
      last = f;
    }
  });

  it("orders roughness wet below dry and dry grass above lush", () => {
    const soil = [1, 0, 0] as const, grass = [0, 1, 0] as const, rock = [0, 0, 1] as const;
    const calm = { dry: 0, moist: 0, snow: 0 };
    expect(surfaceRoughness(soil, { ...calm, moist: 1 })).toBeLessThan(surfaceRoughness(soil, calm));
    expect(surfaceRoughness(grass, { ...calm, dry: 1 })).toBeGreaterThan(surfaceRoughness(grass, calm));
    expect(surfaceRoughness(rock, calm)).toBeLessThan(surfaceRoughness(soil, calm));
  });

  it("flattens fine relief under snow and gives rock the deepest", () => {
    expect(reliefStrength([0, 0, 1], 0)).toBeGreaterThan(reliefStrength([1, 0, 0], 0));
    expect(reliefStrength([1, 0, 0], 0)).toBeGreaterThan(reliefStrength([0, 1, 0], 0));
    for (const w of [[1, 0, 0], [0, 1, 0], [0, 0, 1]] as const) expect(reliefStrength(w, 1)).toBeLessThan(reliefStrength(w, 0) * 0.3);
  });
});

describe("surface detail setting", () => {
  it("defaults to auto, also for saves that predate it, and no preset touches it", () => {
    expect(DEFAULTS.surfaceDetail).toBe("auto");
    expect(graphicsOf({ ...DEFAULTS, ...JSON.parse('{"distance":"far"}') }).surfaceDetail).toBe(true);
    expect(graphicsOf({ ...DEFAULTS, surfaceDetail: "off" }).surfaceDetail).toBe(false);
    for (const p of PRESETS) expect("surfaceDetail" in p.q).toBe(false);
  });
});
