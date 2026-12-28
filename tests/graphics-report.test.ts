import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { graphicsReport } from "../components/cruise/graphicsReport";

const renderer = {
  getDrawingBufferSize: (v: THREE.Vector2) => v.set(2560, 1440),
  getPixelRatio: () => 2,
} as unknown as THREE.WebGLRenderer;

function build(count: number) {
  const root = new THREE.Group();
  root.add(new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), count));
  const sun = new THREE.DirectionalLight();
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  root.add(sun);
  return root;
}

describe("graphicsReport", () => {
  it("reports dimensions, samples, shadow map and counts", () => {
    const r = graphicsReport(renderer, build(10), [{ samples: 4 }, { samples: 4 }]);
    expect(r).toMatchObject({ width: 2560, height: 1440, pixelRatio: 2, sceneSamples: [4, 4], shadowMap: 2048, instances: 10, triangles: 120 });
  });
  it("fingerprint is stable and changes with content", () => {
    const a = graphicsReport(renderer, build(10), []).fingerprint;
    expect(graphicsReport(renderer, build(10), []).fingerprint).toBe(a);
    expect(graphicsReport(renderer, build(11), []).fingerprint).not.toBe(a);
  });
  it("counts the plants being drawn, near ones and distant ones apart", () => {
    const root = build(10);
    const plants = (lod: "near" | "distant", count: number) => {
      const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), count);
      mesh.userData.plant = lod;
      root.add(mesh);
      return mesh;
    };
    plants("near", 30);
    plants("near", 5);
    plants("distant", 400);
    plants("distant", 7).visible = false;
    expect(graphicsReport(renderer, root, []).plants).toEqual({ near: 35, distant: 400 });
  });

  it("separates resident geometry and planting from what is actually submitted", () => {
    const root = build(10);
    const near = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 25);
    near.userData.plant = "near";
    root.add(near);
    const hidden = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 60);
    hidden.userData.plant = "distant";
    hidden.visible = false;
    root.add(hidden);
    const farAway = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), 40);
    farAway.userData.plant = "distant";
    farAway.position.set(1e6, 0, 0);
    root.add(farAway);
    const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    camera.updateMatrixWorld();
    root.updateMatrixWorld();
    const r = graphicsReport(renderer, root, [], undefined, camera);
    expect(r.residentPlants).toEqual({ near: 25, distant: 100 });
    expect(r.submittedPlants).toEqual({ near: 25, distant: 0 });
    expect(r.geometry.resident.instances).toBe(135);
    expect(r.geometry.submitted.instances).toBe(35);
    expect(r.geometry.submitted.triangles).toBeLessThan(r.geometry.resident.triangles);
    expect(r.shadowCasters).toBe(1);
  });
});
