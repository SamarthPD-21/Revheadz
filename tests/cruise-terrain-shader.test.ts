import * as THREE from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RANGES, World } from "../components/cruise/world";
import { Landscape } from "../lib/cruise/terrain";

afterEach(() => vi.restoreAllMocks());

beforeEach(() => {
  const gradient = { addColorStop() {} };
  const context = new Proxy({}, { get: (_, key) => key === "createLinearGradient" || key === "createRadialGradient" ? () => gradient : () => {} });
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) });
  vi.spyOn(THREE.TextureLoader.prototype, "load").mockImplementation((_, onLoad) => {
    const texture = new THREE.Texture();
    queueMicrotask(() => onLoad?.(texture));
    return texture;
  });
});

type Uniforms = Record<string, { value: unknown }>;
type Ground = Pick<World, "setRange" | "setSurfaceDetail" | "dispose" | "prepareTextures"> & {
  terrainMat: THREE.MeshStandardMaterial;
  surfaceDetail: { step(budgetMs: number): void };
};
const build = () => new World(new Landscape(7), 1) as unknown as Ground;
function compile(world: Ground) {
  const shader = {
    uniforms: {} as Uniforms,
    vertexShader: "#include <common>\n#include <worldpos_vertex>",
    fragmentShader: "#include <common>\n#include <color_fragment>\n#include <roughnessmap_fragment>\n#include <normal_fragment_maps>",
  };
  world.terrainMat.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, undefined as never);
  return shader;
}
const tile = (u: Uniforms) => u.uSurfaceTile.value as THREE.DataTexture;
const built = (world: Ground, u: Uniforms) => {
  world.surfaceDetail.step(Infinity);
  return tile(u);
};

describe("terrain shader grain", () => {
  it("tilts and filters the rock layers and breaks up the scree line by height and slope", () => {
    const world = build();
    const src = compile(world).fragmentShader;
    expect(src).not.toMatch(/sin\(\s*vGround\.y/);
    expect(src).toMatch(/float bedding = dot\(vGround, vec3\([^)]+\)\).*broad.*mottled/);
    expect(src).toContain("fwidth(bedding)");
    expect(src.indexOf("fwidth(bedding)")).toBeLessThan(src.indexOf("if (near > 0.0)"));
    expect(src).toMatch(/sin\(bedding\).*layerFade.*bedrock/);
    expect(src).toMatch(/float alpine = .*vGround\.y/);
    expect(src).toMatch(/float exposure = .*slope.*alpine.*mottled/);
    expect(src).toMatch(/float stone = .*bedrock.*scree/);
    world.dispose();
  });

  it("samples the grain textures only inside the near range, with explicit gradients", () => {
    const src = compile(build()).fragmentShader;
    const branch = src.indexOf("if (near > 0.0) {");
    expect(branch).toBeGreaterThan(0);
    const grained = src.slice(branch, src.indexOf("if (uSurface.x > 0.5) {"));
    expect(src.slice(0, branch).replace(/uniform[^\n]*/g, "")).not.toMatch(/uGrass|uDirt|uRock/);
    expect(grained.match(/textureGrad\(/g)?.length).toBe(8);
    expect(grained).toContain("gravel = textureGrad(uRock, turn");
    expect(grained).toContain("meadow.g - soil.g");
    expect(grained).toContain("rock.g - soil.g");
    expect(src).not.toMatch(/texture2D\(\s*u(Grass|Dirt|Rock|SurfaceTile)/);
  });

  it("samples the packed tile only inside the near-detail branch, with derivatives taken before it", () => {
    const src = compile(build()).fragmentShader;
    const branch = src.indexOf("if (dist < uSurface.y) {");
    expect(branch).toBeGreaterThan(0);
    // the only earlier reads are the parallax march, itself inside its own short reach
    const march = src.indexOf("if (uSurface.x > 0.5 && dist < uRelief.z) {");
    expect(march).toBeGreaterThan(0);
    expect(src.slice(0, march).replace(/uniform[^\n]*/g, "")).not.toMatch(/uSurfaceTile/);
    expect(src.slice(march, branch).replace(/reliefMarch\(uSurfaceTile/g, "")).not.toMatch(/uSurfaceTile/);
    expect(src.slice(branch)).not.toMatch(/dFdx|dFdy|fwidth|texture2D/);
    expect(src).toMatch(/textureGrad\(\s*uSurfaceTile/);
  });

  it("composes with the seasons and applies relief and roughness after three has set them", () => {
    const src = compile(build()).fragmentShader;
    const winter = src.indexOf("if (uSeason > 2.5)");
    expect(src.indexOf("if (uSurface.x > 0.5) {")).toBeGreaterThan(winter);
    expect(src.indexOf("roughnessFactor = ")).toBeGreaterThan(src.indexOf("#include <roughnessmap_fragment>"));
    expect(src.indexOf("normal = normalize(")).toBeGreaterThan(src.indexOf("#include <normal_fragment_maps>"));
    expect(src).toMatch(/1\.0 - [\d.]+ \* snow/);
    expect(src.match(/uniform sampler2D[^;]*;/g)!.join().match(/u[A-Z]\w+/g)!.length).toBeLessThanOrEqual(5);
  });

  it("follows the graphics preset and the setting without recompiling, and disposes its tiles", () => {
    const world = build();
    const { uniforms } = compile(world);
    const surface = uniforms.uSurface.value as THREE.Vector3;
    const version = world.terrainMat.version;
    expect(tile(uniforms).image.width).toBe(1);
    const medium = built(world, uniforms);
    expect(medium.image.width).toBe(256);
    expect([surface.x, surface.y, surface.z]).toEqual([1, 45, 0]);
    const gone = vi.fn();
    medium.addEventListener("dispose", gone);

    world.setRange(RANGES.extreme);
    expect(built(world, uniforms).image.width).toBe(512);
    expect(gone).toHaveBeenCalledOnce();
    expect([surface.x, surface.y, surface.z]).toEqual([1, 120, 1]);
    world.setRange(RANGES.far);
    expect([surface.x, surface.y, surface.z]).toEqual([1, 80, 0]);
    world.setRange(RANGES.near);
    expect([surface.x, surface.y]).toEqual([1, 0]);
    expect(built(world, uniforms).image.width).toBe(1);

    world.setRange(RANGES.medium);
    world.setSurfaceDetail(false);
    expect([surface.x, surface.y]).toEqual([0, 0]);
    expect(built(world, uniforms).image.width).toBe(1);
    world.setSurfaceDetail(true);
    const last = built(world, uniforms);
    expect(last.image.width).toBe(256);
    const disposed = vi.fn();
    last.addEventListener("dispose", disposed);
    expect(world.terrainMat.version).toBe(version);
    world.dispose();
    expect(disposed).toHaveBeenCalledOnce();
  }, 60_000);

  it("uploads the tile during warm-up", async () => {
    const world = build();
    const { uniforms } = compile(world);
    const uploaded: THREE.Texture[] = [];
    await world.prepareTextures({ initTexture: (t: THREE.Texture) => uploaded.push(t) } as unknown as THREE.WebGLRenderer);
    expect(tile(uniforms).image.width).toBe(256);
    expect(uploaded).toContain(tile(uniforms));
    world.dispose();
  }, 60_000);
});
