import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { PlantSectors, PlantSlab } from "../lib/cruise/plantSlab";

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

describe("sheared instance bounds", () => {
  it("covers a leaning crown whose matrix stretches further than any one column", () => {
    const mats = Float32Array.from([2, 0, 0, 0, 0.5, 2, 0.5, 0, 0, 0, 2, 0, 0, 0, 0, 1]);
    const slab = new PlantSlab(new THREE.BoxGeometry(2, 10, 2).translate(0, 5, 0), new THREE.MeshBasicMaterial(), 1, false);
    slab.write([{ src: { x: 0, z: 0, fraction: 0, mats, cols: new Float32Array(3) }, distance: 0, count: 1 }], [1]);
    const corner = new THREE.Vector3();
    const matrix = new THREE.Matrix4().fromArray(mats);
    for (const x of [-1, 1]) for (const y of [0, 10]) for (const z of [-1, 1]) {
      expect(slab.mesh.boundingSphere!.containsPoint(corner.set(x, y, z).applyMatrix4(matrix))).toBe(true);
    }
  });
});

describe("plant sectors", () => {
  const cellAt = (x: number, z: number, n: number) => ({
    x, z, fraction: 0.5,
    mats: Float32Array.from({ length: n * 16 }, (_, i) => (i % 16 === 0 || i % 16 === 5 || i % 16 === 10 || i % 16 === 15 ? 1 : i % 16 === 12 ? x : i % 16 === 14 ? z : 0)),
    cols: new Float32Array(n * 3),
  });
  const make = (capacity: number) => new PlantSectors(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), capacity);
  const batchesFor = (cells: ReturnType<typeof cellAt>[]) => cells.map((src) => ({ src, distance: 0, count: src.cols.length / 3 }));
  const total = (s: PlantSectors) => s.slabs.reduce((n, slab) => n + slab.mesh.count, 0);
  const ring = Array.from({ length: 12 }, (_, i) => cellAt(Math.cos((i + 0.5) * Math.PI / 6) * 400, Math.sin((i + 0.5) * Math.PI / 6) * 400, 5));

  it("splits cells by where they stand, each batch bounded round its own part", () => {
    const sectors = make(600);
    const cells = [cellAt(10, 10, 4), ...ring];
    expect(sectors.write(batchesFor(cells), cells.map((c) => c.cols.length / 3), 0, 0, 150)).toBe(64);
    expect(total(sectors)).toBe(64);
    const used = sectors.slabs.filter((s) => s.mesh.count);
    expect(used.length).toBe(sectors.slabs.length - 1);
    expect(sectors.slabs.at(-1)!.mesh.count).toBe(0);
    for (const { mesh } of sectors.slabs) {
      expect(mesh.frustumCulled).toBe(true);
      expect(mesh.visible).toBe(mesh.count > 0);
      const m = new THREE.Matrix4(), p = new THREE.Vector3();
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, m);
        expect(mesh.boundingSphere!.containsPoint(p.setFromMatrixPosition(m))).toBe(true);
      }
    }
    for (const { mesh } of used.slice(1)) expect(mesh.boundingSphere!.radius).toBeLessThan(200);
  });

  it("spills a crowded sector into the overflow batch without losing a plant", () => {
    const capacity = 600;
    const sectors = make(capacity);
    const cells = Array.from({ length: 60 }, (_, i) => cellAt(400 + (i % 6), 20 + (i % 5), 10));
    expect(sectors.write(batchesFor(cells), cells.map(() => 10), 0, 0, 150)).toBe(capacity);
    expect(total(sectors)).toBe(capacity);
    expect(sectors.slabs.at(-1)!.mesh.count).toBeGreaterThan(0);
    expect(sectors.slabs.at(-1)!.capacity).toBe(capacity);
  });

  it("uploads nothing for an unchanged refill and empties batches that lost their cells", () => {
    const sectors = make(600);
    const takes = ring.map(() => 5);
    sectors.write(batchesFor(ring), takes, 0, 0, 150);
    const versions = () => sectors.slabs.flatMap(({ mesh }) => [mesh.instanceMatrix.version, mesh.instanceColor!.version, mesh.geometry.getAttribute("sceneryRank") instanceof THREE.InstancedBufferAttribute ? (mesh.geometry.getAttribute("sceneryRank") as THREE.InstancedBufferAttribute).version : -1]);
    const before = versions();
    sectors.write(batchesFor(ring), takes, 0, 0, 150);
    expect(versions()).toEqual(before);
    expect(sectors.write(batchesFor(ring.slice(0, 1)), [5], 0, 0, 150)).toBe(5);
    expect(total(sectors)).toBe(5);
  });

  it("gives every batch its own geometry and releases each once", () => {
    const sectors = make(60);
    expect(new Set(sectors.slabs.map((s) => s.mesh.geometry)).size).toBe(sectors.slabs.length);
    let disposed = 0;
    for (const { mesh } of sectors.slabs) mesh.geometry.addEventListener("dispose", () => disposed++);
    sectors.slabs.forEach((s) => s.dispose());
    expect(disposed).toBe(sectors.slabs.length);
  });
});

describe("plant slab culling", () => {
  const at = (x: number, y: number, z: number, s = 1) => Float32Array.from([s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, x, y, z, 1]);
  const cell = (x: number, y: number, z: number, n = 1) => ({
    x, z, fraction: 0,
    mats: Float32Array.from({ length: n * 16 }, (_, i) => { const m = at(x + i * 0.1, y, z); return m[i % 16]; }),
    cols: Float32Array.from({ length: n * 3 }, () => 0.5),
  });

  it("drops empty batches and culls whole cells outside main frustum", () => {
    const slab = new PlantSlab(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 8, false);
    const a = cell(0, -10, 0, 2);
    const b = cell(500, -10, 0, 2);
    const main = [{ nx: 0, ny: 0, nz: -1, d: -1 }, { nx: 0, ny: 0, nz: 1, d: 100 }, { nx: 1, ny: 0, nz: 0, d: 50 }, { nx: -1, ny: 0, nz: 0, d: 50 }, { nx: 0, ny: 1, nz: 0, d: 50 }, { nx: 0, ny: -1, nz: 0, d: 50 }];
    const n = slab.write([{ src: a, distance: 0, count: 2 }, { src: b, distance: 1, count: 2 }], [2, 2], { main, shadowPrefix: 0, perInstance: false });
    expect(n).toBe(2);
    expect(slab.mesh.count).toBe(2);
  });

  it("keeps shadow-prefix instances when outside main but inside shadow mask", () => {
    const slab = new PlantSlab(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 8, false);
    const a = cell(0, -10, 0, 1);
    const b = cell(20, -10, 0, 1);
    const main = [{ nx: 0, ny: 0, nz: -1, d: -1 }, { nx: 0, ny: 0, nz: 1, d: 100 }, { nx: 1, ny: 0, nz: 0, d: 5 }, { nx: -1, ny: 0, nz: 0, d: 5 }, { nx: 0, ny: 1, nz: 0, d: 50 }, { nx: 0, ny: -1, nz: 0, d: 50 }];
    const shadow = [{ nx: 0, ny: 0, nz: -1, d: -1 }, { nx: 0, ny: 0, nz: 1, d: 100 }, { nx: 1, ny: 0, nz: 0, d: 50 }, { nx: -1, ny: 0, nz: 0, d: 50 }, { nx: 0, ny: 1, nz: 0, d: 50 }, { nx: 0, ny: -1, nz: 0, d: 50 }];
    // both in shadow prefix; b is outside main but inside shadow
    slab.write([{ src: a, distance: 0, count: 1 }, { src: b, distance: 1, count: 1 }], [1, 1], { main, shadow, shadowPrefix: 2, perInstance: false });
    expect(slab.shadowCount).toBe(2);
    expect(slab.mesh.count).toBe(2);
  });

  it("compacts partially visible expensive batches and keeps stable source ranks", () => {
    const slab = new PlantSlab(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 8, true);
    const src = {
      x: 0, z: 0, fraction: 0,
      mats: Float32Array.from([
        ...at(0, 0, -10), // visible
        ...at(100, 0, -10), // outside
        ...at(1, 0, -10), // visible
      ]),
      cols: Float32Array.from([1, 0, 0, 0, 1, 0, 0, 0, 1]),
    };
    const main = [{ nx: 0, ny: 0, nz: -1, d: -1 }, { nx: 0, ny: 0, nz: 1, d: 100 }, { nx: 1, ny: 0, nz: 0, d: 10 }, { nx: -1, ny: 0, nz: 0, d: 10 }, { nx: 0, ny: 1, nz: 0, d: 50 }, { nx: 0, ny: -1, nz: 0, d: 50 }];
    const n = slab.write([{ src, distance: 0, count: 3 }], [3], { main, shadowPrefix: 0, perInstance: true });
    expect(n).toBe(2);
    const ranks = slab.mesh.geometry.getAttribute("sceneryRank").array as Float32Array;
    expect(ranks[0]).toBeCloseTo(0 / 3);
    expect(ranks[1]).toBeCloseTo(2 / 3);
  });

  const box = (half: number) => [{ nx: 0, ny: 0, nz: -1, d: -1 }, { nx: 0, ny: 0, nz: 1, d: 100 }, { nx: 1, ny: 0, nz: 0, d: half }, { nx: -1, ny: 0, nz: 0, d: half }, { nx: 0, ny: 1, nz: 0, d: 50 }, { nx: 0, ny: -1, nz: 0, d: 50 }];

  it("uploads nothing while the view moves but shows the same plants", () => {
    for (const perInstance of [false, true]) {
      const slab = new PlantSlab(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 8, true);
      const batches = [{ src: cell(0, 0, -10, 3), distance: 0, count: 3 }, { src: cell(500, 0, -10, 2), distance: 1, count: 2 }];
      const view = (half: number) => ({ main: box(half), shadow: box(half), reflection: box(half), shadowPrefix: 3, perInstance });
      expect(slab.write(batches, [3, 2], view(10))).toBe(3);
      const attributes = [slab.mesh.instanceMatrix, slab.mesh.instanceColor!, slab.mesh.geometry.getAttribute("sceneryRank") as THREE.InstancedBufferAttribute];
      for (const a of attributes) a.clearUpdateRanges();
      const versions = attributes.map((a) => a.version);
      const built = slab.boundsBuilt;
      for (const half of [10.5, 9, 12]) slab.write(batches, [3, 2], view(half));
      expect(attributes.map((a) => a.version)).toEqual(versions);
      expect(slab.lastUploadBytes).toBe(0);
      expect(slab.boundsBuilt).toBe(built);
    }
  });

  it("uploads only from the first run that the view changed", () => {
    const slab = new PlantSlab(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 8, false);
    const batches = [{ src: cell(0, 0, -10, 2), distance: 0, count: 2 }, { src: cell(30, 0, -10, 2), distance: 1, count: 2 }];
    expect(slab.write(batches, [2, 2], { main: box(10), shadowPrefix: 0 })).toBe(2);
    slab.mesh.instanceMatrix.clearUpdateRanges();
    expect(slab.write(batches, [2, 2], { main: box(40), shadowPrefix: 0 })).toBe(4);
    expect(slab.mesh.instanceMatrix.updateRanges).toEqual([{ start: 2 * 16, count: 2 * 16 }]);
  });

  it("brings back a caster when only the shadow view changes", () => {
    const slab = new PlantSlab(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 4, false);
    const batches = [{ src: cell(30, 0, -10), distance: 0, count: 1 }];
    expect(slab.write(batches, [1], { main: box(10), shadow: box(10), shadowPrefix: 1 })).toBe(0);
    expect(slab.write(batches, [1], { main: box(10), shadow: box(40), shadowPrefix: 1 })).toBe(1);
    expect(slab.shadowCount).toBe(1);
  });

  it("keeps a plant whose model stands well above its origin", () => {
    const slab = new PlantSlab(new THREE.BoxGeometry(1, 1, 1).translate(0, 40, 0), new THREE.MeshBasicMaterial(), 4, false);
    const main = [{ nx: 0, ny: 1, nz: 0, d: -30 }];
    expect(slab.write([{ src: cell(0, 0, 0), distance: 0, count: 1 }], [1], { main, shadowPrefix: 0 })).toBe(1);
  });

  it("uses per-instance scale when testing intersecting cells", () => {
    const slab = new PlantSlab(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial(), 4, false);
    const s = 5;
    const src = {
      x: 16, z: -10, fraction: 0,
      mats: Float32Array.from([...at(16, 0, -10, s)]),
      cols: Float32Array.from([1, 1, 1]),
    };
    const main = [{ nx: 0, ny: 0, nz: -1, d: -1 }, { nx: 0, ny: 0, nz: 1, d: 100 }, { nx: 1, ny: 0, nz: 0, d: 10 }, { nx: -1, ny: 0, nz: 0, d: 10 }, { nx: 0, ny: 1, nz: 0, d: 50 }, { nx: 0, ny: -1, nz: 0, d: 50 }];
    const n = slab.write([{ src, distance: 0, count: 1 }], [1], { main, shadowPrefix: 0, perInstance: true });
    expect(n).toBe(1);
  });
});
