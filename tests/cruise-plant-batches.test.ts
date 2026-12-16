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
});
