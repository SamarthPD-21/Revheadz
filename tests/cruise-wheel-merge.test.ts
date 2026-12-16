import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { makeWheel } from "../components/cruise/carModel";

describe("wheel meshes", () => {
  it("draws the rim lip and spokes as one mesh per material", () => {
    const wheel = makeWheel(0.34, 0.22, [200, 30, 30], 1, 7);
    const meshes: THREE.Mesh[] = [];
    wheel.traverse((o) => o instanceof THREE.Mesh && meshes.push(o));
    const materials = new Set(meshes.map((m) => m.material));
    expect(meshes.length).toBe(materials.size);
    expect(meshes.length).toBe(5);
    const rim = meshes.find((m) => (m.material as THREE.MeshStandardMaterial).metalness === 0.9)!;
    const torus = new THREE.TorusGeometry(0.34 * 0.7 - 0.008, 0.016, 8, 36).toNonIndexed().getAttribute("position").count;
    expect(rim.geometry.getAttribute("position").count).toBeGreaterThan(torus);
  });
});
