import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { World } from "../components/cruise/world";
import { Landscape } from "../lib/cruise/terrain";

afterEach(() => vi.restoreAllMocks());

describe("terrain shader grain", () => {
  it("samples the grain textures only inside the near range, with explicit gradients", () => {
    const gradient = { addColorStop() {} };
    const context = new Proxy({}, { get: (_, key) => key === "createLinearGradient" || key === "createRadialGradient" ? () => gradient : () => {} });
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) });
    vi.spyOn(THREE.TextureLoader.prototype, "load").mockImplementation(() => new THREE.Texture());
    const world = new World(new Landscape(7), 1) as unknown as { terrainMat: THREE.MeshStandardMaterial };
    const shader = { uniforms: {}, vertexShader: "#include <common>\n#include <worldpos_vertex>", fragmentShader: "#include <common>\n#include <color_fragment>" };
    world.terrainMat.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, undefined as never);
    const src = shader.fragmentShader;
    const branch = src.indexOf("if (near > 0.0) {");
    expect(branch).toBeGreaterThan(0);
    const grained = src.slice(branch);
    expect(src.slice(0, branch).replace(/uniform[^\n]*/, "")).not.toMatch(/uGrass|uDirt|uRock/);
    expect(grained.match(/textureGrad\(/g)?.length).toBe(6);
    expect(grained).not.toMatch(/texture2D\(\s*u(Grass|Dirt|Rock)/);
  });
});
