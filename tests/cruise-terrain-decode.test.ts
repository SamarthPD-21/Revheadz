import * as THREE from "three";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RANGES, World } from "../components/cruise/world";
import { Landscape } from "../lib/cruise/terrain";

beforeEach(() => {
  const gradient = { addColorStop() {} };
  const context = new Proxy({}, { get: (_, key) => key === "createLinearGradient" || key === "createRadialGradient" ? () => gradient : () => {} });
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) });
  vi.spyOn(THREE.TextureLoader.prototype, "load").mockImplementation(() => new THREE.Texture());
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// The ground meshes share one material, and a renderer does not send its uniforms again between
// them: whatever differs from mesh to mesh has to travel with the geometry.
it("unpacks every ground mesh by its own geometry, whichever is drawn first", () => {
  const land = new Landscape(21);
  land.road.ensure(7000);
  const world = new World(new Landscape(21), 1);
  world.setRange(RANGES.near);
  // a road cutting, where banks are laid beside the tiles
  const p = land.road.at(5900);
  world.update(p.x, p.z, 5900, Infinity, false);
  const material = (world as unknown as { terrainMat: THREE.MeshStandardMaterial }).terrainMat;
  const ground: THREE.Mesh[] = [];
  world.group.traverse((node) => { if (node instanceof THREE.Mesh && node.material === material && node.geometry.drawRange.count > 0) ground.push(node); });

  const scales = new Set<number>();
  for (const { geometry } of ground) {
    const decode = (geometry.userData.meshDecode ?? { scale: [1, 1, 1], offset: [0, 0, 0] }) as { scale: number[]; offset: number[] };
    for (const [name, want] of [["decodeScale", decode.scale], ["decodeOffset", decode.offset]] as const) {
      const attr = geometry.getAttribute(name) as THREE.InstancedBufferAttribute;
      expect(attr.isInstancedBufferAttribute).toBe(true);
      want.forEach((v, i) => expect(attr.array[i]).toBeCloseTo(v, 4));
    }
    scales.add(Math.round(geometry.getAttribute("decodeScale").getX(0)));
  }
  // tiles, road banks and the far ground are each packed differently
  expect(scales.size).toBeGreaterThanOrEqual(3);

  const shader = { uniforms: {}, vertexShader: "#include <common>\n#include <begin_vertex>\n#include <worldpos_vertex>", fragmentShader: "" };
  material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, undefined as never);
  expect(shader.vertexShader).toContain("transformed * decodeScale + decodeOffset");
  expect(shader.vertexShader).not.toMatch(/uniform vec3 [^;]*decode/i);
  world.dispose();
}, 60_000);
