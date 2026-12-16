import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { PlantSlab } from "../lib/cruise/plantSlab";

const cell = (n: number, seed: number, fraction = 0) => ({
  x: 0,
  z: 0,
  fraction,
  mats: Float32Array.from({ length: n * 16 }, (_, i) => seed + i),
  cols: Float32Array.from({ length: n * 3 }, (_, i) => seed + i / 100),
});

describe("plant slab", () => {
  it("writes cells back to back, caps each take, and sets ranks only for card slabs", () => {
    const a = cell(3, 1);
    const b = cell(4, 500, 0.5);
    const batches = [{ src: a, distance: 0, count: 3 }, { src: b, distance: 1, count: 4 }];
    const slab = new PlantSlab(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), 10, true);
    expect(slab.write(batches, [3, 2])).toBe(5);
    expect(slab.mesh.count).toBe(5);
    const m = slab.mesh.instanceMatrix.array as Float32Array;
    expect(Array.from(m.subarray(0, 48))).toEqual(Array.from(a.mats));
    expect(Array.from(m.subarray(48, 80))).toEqual(Array.from(b.mats.subarray(0, 32)));
    const ranks = slab.mesh.geometry.getAttribute("sceneryRank").array as Float32Array;
    expect(ranks[3]).toBeCloseTo(0.5 / 4);
    expect(ranks[4]).toBeCloseTo(1.5 / 4);
    expect(slab.write(batches, [1])).toBe(1);
    expect(slab.mesh.count).toBe(1);
    expect(new PlantSlab(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), 4, false).mesh.geometry.getAttribute("sceneryRank")).toBeUndefined();
  });

  it("releases its mesh and geometry once", () => {
    const slab = new PlantSlab(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), 2, false);
    let disposed = 0;
    slab.mesh.geometry.addEventListener("dispose", () => disposed++);
    slab.dispose();
    expect(disposed).toBe(1);
  });
});

describe("plant slab bounds", () => {
  const at = (x: number, y: number, z: number, s = 1) => Float32Array.from([s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, x, y, z, 1]);
  const one = (x: number, y: number, z: number, s = 1) => ({ x, z, fraction: 0, mats: at(x, y, z, s), cols: new Float32Array(3) });

  it("wraps every written instance and its model, and shrinks with the refill", () => {
    const slab = new PlantSlab(new THREE.BoxGeometry(2, 10, 2).translate(0, 5, 0), new THREE.MeshBasicMaterial(), 8, false);
    const cells = [one(-60, 0, 10), one(80, 30, -20, 2), one(5, 4, 90)];
    slab.write(cells.map((src) => ({ src, distance: 0, count: 1 })), [1, 1, 1]);
    const sphere = slab.mesh.boundingSphere!;
    for (const c of cells) {
      const reach = new THREE.Sphere(new THREE.Vector3(0, 5, 0), Math.hypot(1, 5, 1)).clone();
      const scale = c.mats[0];
      const farthest = new THREE.Vector3(c.x, c.mats[13] + 5 * scale, c.z).distanceTo(sphere.center) + reach.radius * scale;
      expect(farthest).toBeLessThanOrEqual(sphere.radius);
    }
    expect(sphere.radius).toBeLessThan(200);
    slab.write([{ src: cells[2], distance: 0, count: 1 }], [1]);
    expect(slab.mesh.boundingSphere!.center.x).toBe(5);
    expect(slab.mesh.boundingSphere!.radius).toBeLessThan(30);
  });
});

describe("plant slab incremental writes", () => {
  const make = (n: number, seed: number) => ({ x: 0, z: 0, fraction: 0, mats: Float32Array.from({ length: n * 16 }, (_, i) => (i % 16 === 0 || i % 16 === 5 || i % 16 === 10 ? 1 : i % 16 > 11 ? seed + (i % 16) : 0)), cols: Float32Array.from({ length: n * 3 }, (_, i) => seed + i) });
  const batch = (src: ReturnType<typeof make>) => ({ src, distance: 0, count: src.cols.length / 3 });
  const fresh = (cells: ReturnType<typeof make>[], takes: number[]) => {
    const s = new PlantSlab(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), 20, true);
    s.write(cells.map(batch), takes);
    return s;
  };

  it("uploads only the changed slots yet matches a full rewrite", () => {
    const [a, b, c, d] = [make(3, 1), make(2, 100), make(4, 200), make(2, 300)];
    const slab = fresh([a, b, c], [3, 2, 4]);
    const m = slab.mesh.instanceMatrix;
    m.clearUpdateRanges();
    slab.write([a, b, d].map(batch), [3, 2, 2]);
    expect(m.updateRanges).toEqual([{ start: 5 * 16, count: 2 * 16 }]);
    const ref = fresh([a, b, d], [3, 2, 2]);
    for (const k of ["instanceMatrix", "instanceColor"] as const) {
      expect(Array.from((slab.mesh[k]!.array as Float32Array).subarray(0, 7 * (k === "instanceMatrix" ? 16 : 3)))).toEqual(Array.from((ref.mesh[k]!.array as Float32Array).subarray(0, 7 * (k === "instanceMatrix" ? 16 : 3))));
    }
    expect(slab.mesh.boundingSphere!.radius).toBeCloseTo(ref.mesh.boundingSphere!.radius);
    expect(slab.mesh.boundingSphere!.center.toArray()).toEqual(ref.mesh.boundingSphere!.center.toArray());
  });

  it("uploads nothing when nothing changed, rewrites shifted cells and keeps pending ranges", () => {
    const [a, b] = [make(3, 1), make(2, 100)];
    const slab = fresh([a, b], [3, 2]);
    const m = slab.mesh.instanceMatrix;
    m.clearUpdateRanges();
    const v = m.version;
    slab.write([a, b].map(batch), [3, 2]);
    expect(m.version).toBe(v);
    slab.write([b, a].map(batch), [2, 3]);
    expect(m.updateRanges).toEqual([{ start: 0, count: 5 * 16 }]);
    expect(Array.from((m.array as Float32Array).subarray(0, 32))).toEqual(Array.from(b.mats));
    m.clearUpdateRanges();
    slab.write([b, a].map(batch), [2, 2]);
    slab.write([b, a].map(batch), [2, 3]);
    expect(m.updateRanges).toEqual([{ start: 2 * 16, count: 3 * 16 }]);
  });
});
