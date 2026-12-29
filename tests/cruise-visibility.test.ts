import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { classifyAABB, classifyBounds, classifySphere, emptyBounds, expandBounds, extractFrustumPlanes, includePoint, makeFrustum, sameMatrix16, copyMatrix16, makeViewMasks, viewChanged, VIEW_KEY_SIZE } from "../lib/cruise/visibility";
import { shadowFrustum } from "../lib/cruise/shadowFrustum";

function frustumFromCamera(cam: THREE.PerspectiveCamera) {
  cam.updateMatrixWorld(true);
  const m = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  return { frustum: extractFrustumPlanes(m.elements, makeFrustum()), matrix: m };
}

describe("cruise visibility", () => {
  it("classifies inside, touching and outside sphere bounds", () => {
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    cam.position.set(0, 0, 0);
    cam.lookAt(0, 0, -1);
    const { frustum } = frustumFromCamera(cam);
    const p = frustum.planes;
    expect(classifySphere(p, 0, 0, -10, 1)).toBe("inside");
    // touching near plane at z = -0.1
    expect(classifySphere(p, 0, 0, 0, 0.1)).not.toBe("outside");
    expect(classifySphere(p, 0, 0, 10, 1)).toBe("outside");
  });

  it("classifies AABB inside, intersecting and outside", () => {
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    cam.position.set(0, 0, 0);
    cam.lookAt(0, 0, -1);
    const { frustum } = frustumFromCamera(cam);
    const p = frustum.planes;
    expect(classifyAABB(p, -1, -1, -11, 1, 1, -9)).toBe("inside");
    expect(classifyAABB(p, -1, -1, -0.2, 1, 1, 0.2)).toBe("intersect");
    expect(classifyAABB(p, 50, 50, -10, 51, 51, -9)).toBe("outside");
  });

  it("handles transformed boxes through AABB classification", () => {
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 200);
    cam.position.set(0, 10, 20);
    cam.lookAt(0, 0, -20);
    const { frustum } = frustumFromCamera(cam);
    const box = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(0, 0, -20), new THREE.Vector3(4, 4, 4));
    const m = new THREE.Matrix4().makeRotationY(Math.PI / 4).setPosition(5, 0, -10);
    box.applyMatrix4(m);
    const result = classifyAABB(frustum.planes, box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z);
    expect(result === "inside" || result === "intersect").toBe(true);

    const farBox = new THREE.Box3().setFromCenterAndSize(new THREE.Vector3(0, 0, -20), new THREE.Vector3(2, 2, 2));
    farBox.applyMatrix4(new THREE.Matrix4().setPosition(500, 0, 0));
    expect(classifyAABB(frustum.planes, farBox.min.x, farBox.min.y, farBox.min.z, farBox.max.x, farBox.max.y, farBox.max.z)).toBe("outside");
  });

  it("expands bounds for sway margins and classifies conservatively", () => {
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    cam.position.set(0, 0, 0);
    cam.lookAt(0, 0, -1);
    const { frustum } = frustumFromCamera(cam);
    const b = emptyBounds();
    includePoint(b, 0, 0, -100.05);
    // just outside far plane
    expect(classifyBounds(frustum.planes, b)).toBe("outside");
    expandBounds(b, 0.2);
    expect(classifyBounds(frustum.planes, b)).not.toBe("outside");
  });

  it("supports independent pass masks and camera rotation invalidation", () => {
    const cam = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    cam.position.set(0, 0, 0);
    cam.lookAt(0, 0, -1);
    const a = frustumFromCamera(cam);
    const keyA = new Float64Array(16);
    copyMatrix16(keyA, a.matrix.elements);

    cam.lookAt(1, 0, -1);
    const b = frustumFromCamera(cam);
    expect(sameMatrix16(keyA, b.matrix.elements)).toBe(false);

    // object to the right should be outside original forward frustum but may enter after rotation
    const right = { minX: 30, minY: -1, minZ: -20, maxX: 31, maxY: 1, maxZ: -19 };
    const before = classifyBounds(a.frustum.planes, right);
    const after = classifyBounds(b.frustum.planes, right);
    expect(before).toBe("outside");
    expect(after === "inside" || after === "intersect").toBe(true);
  });

  it("sees a change in the shadow or mirror view while the camera is still", () => {
    const masks = makeViewMasks();
    const key = new Float64Array(VIEW_KEY_SIZE);
    viewChanged(masks, key);
    expect(viewChanged(masks, key)).toBe(false);
    for (const view of [masks.main, masks.shadow, masks.reflection]) {
      view.planes[5].d += 1;
      expect(viewChanged(masks, key)).toBe(true);
      expect(viewChanged(masks, key)).toBe(false);
    }
  });

  it("builds the shadow frustum the renderer will use, before it has drawn any shadow", () => {
    const sun = new THREE.DirectionalLight();
    Object.assign(sun.shadow.camera, { left: -48, right: 48, top: 48, bottom: -48, near: 1, far: 250 });
    sun.position.set(530, 90, -310);
    sun.target.position.set(500, 0, -300);
    const early = shadowFrustum(sun, new THREE.OrthographicCamera(), makeFrustum());

    sun.updateMatrixWorld();
    sun.target.updateMatrixWorld();
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.updateMatrices(sun);
    const drawn = frustumFromCamera(sun.shadow.camera as unknown as THREE.PerspectiveCamera).frustum;
    for (let i = 0; i < 6; i++) {
      for (const k of ["nx", "ny", "nz", "d"] as const) expect(early.planes[i][k]).toBeCloseTo(drawn.planes[i][k], 6);
    }
    expect(classifySphere(early.planes, 500, 0, -300, 1)).toBe("inside");
  });

  it("treats stale pooled bounds as unsafe until refreshed by expansion", () => {
    const b = emptyBounds();
    includePoint(b, 0, 0, 0);
    includePoint(b, 1, 1, 1);
    // simulate stale reuse for a larger instance by expanding
    expandBounds(b, 2);
    expect(b.minX).toBe(-2);
    expect(b.maxX).toBe(3);
  });
});
