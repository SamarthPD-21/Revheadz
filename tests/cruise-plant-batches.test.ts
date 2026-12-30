import { describe, expect, it } from "vitest";
import { packPlantBatches, selectPlantBatches, type PlantCell } from "../lib/cruise/plantBatches";

const cell = (x: number, z: number, n: number, fraction = 0): PlantCell => ({ x, z, cols: new Float32Array(n * 3), fraction });
const base = {
  camTile: { x: 0, z: 0 },
  centre: { x: 0, y: 0 },
  tileSize: 200,
  ringLimit: 2,
  meadow: false,
  distant: false,
  start: 80,
  end: 95,
  density: 1,
  reach: 400,
  grassReach: 60,
};

describe("plant batch selection", () => {
  const tiles = [{ ix: 0, iz: 0, ready: [cell(10, 10, 10), cell(300, 0, 10), cell(50, 0, 10, 0.5)] }, { ix: 9, iz: 0, ready: [cell(5, 5, 10)] }];

  it("keeps near cells in tile order, drops far cells and far tiles", () => {
    const out = selectPlantBatches({ ...base, tiles });
    expect(out.map((b) => b.src.x)).toEqual([10, 50]);
    expect(out.map((b) => b.count)).toEqual([10, 10]);
  });

  it("applies density with the per-cell fraction, and takes more distant plants", () => {
    const near = selectPlantBatches({ ...base, density: 0.55, tiles });
    expect(near.map((b) => b.count)).toEqual([5, 6]);
    const far = selectPlantBatches({ ...base, distant: true, density: 0.5, tiles });
    expect(far.length).toBe(3);
  });

  it.each([1, 1.2])("keeps nearby diagonal meadow across a tile boundary at ring %s", (ringLimit) => {
    const near = cell(210, 210, 10);
    const corner = [{ ix: 1, iz: 1, ready: [near, cell(350, 350, 10)] }];
    for (const x of [199, 201]) {
      const out = selectPlantBatches({
        ...base, meadow: true, ringLimit, tiles: corner,
        camTile: { x: Math.floor(x / base.tileSize), z: 0 }, centre: { x, y: 199 },
      });
      expect(out.map((batch) => batch.src)).toEqual([near]);
    }
  });

  it("limits meadow to the grass reach", () => {
    const out = selectPlantBatches({ ...base, meadow: true, tiles });
    expect(out.map((b) => b.src.x)).toEqual([10, 50]);
  });

  it("packs to capacity, nearest first for shadow casters, and marks the shadow prefix", () => {
    const b = selectPlantBatches({ ...base, tiles });
    b.reverse();
    const r = packPlantBatches(b, 15, true);
    expect(b.map((x) => x.src.x)).toEqual([10, 50]);
    expect(r).toEqual({ takes: [10, 5], used: 15, shadowCount: 15 });
    expect(packPlantBatches(b, 0, false)).toEqual({ takes: [], used: 0, shadowCount: 0 });
  });

  it("derives the shadow caster prefix from the fitted volume distance", () => {
    const near = cell(10, 0, 4);
    const mid = cell(55, 0, 4);
    const far = cell(95, 0, 4);
    const batches = selectPlantBatches({ ...base, start: 0, end: 999, tiles: [{ ix: 0, iz: 0, ready: [far, near, mid] }] });
    const tight = packPlantBatches(batches.map((b) => ({ ...b })), 99, true, [], { takes: [], used: 0, shadowCount: 0 }, undefined, 20);
    const wide = packPlantBatches(batches.map((b) => ({ ...b })), 99, true, [], { takes: [], used: 0, shadowCount: 0 }, undefined, 70);
    // tight limit = 20 + cellMargin => includes near+mid (55m), excludes far (95m)
    expect(tight.shadowCount).toBe(8);
    expect(wide.shadowCount).toBe(12);
    expect(wide.shadowCount).toBeGreaterThan(tight.shadowCount);
  });

  it("reuses batch objects and the takes array between passes with identical results", () => {
    const out: ReturnType<typeof selectPlantBatches<PlantCell>> = [];
    const pool: typeof out = [];
    const takes: number[] = [];
    const first = selectPlantBatches({ ...base, tiles }, out, pool);
    const fresh = packPlantBatches(selectPlantBatches({ ...base, tiles }), 15, true);
    const reused = packPlantBatches(first, 15, true, takes);
    expect(reused).toEqual(fresh);
    expect(reused.takes).toBe(takes);
    const again = selectPlantBatches({ ...base, density: 0.55, tiles }, out, pool);
    expect(again).toBe(out);
    expect(again.map((b) => b.count)).toEqual([5, 6]);
    expect(new Set(again).size).toBe(2);
    expect(pool.length).toBe(2);
    expect(again.every((b) => pool.includes(b))).toBe(true);
    packPlantBatches(again, 0, false, takes);
    expect(takes).toEqual([]);
  });
});
