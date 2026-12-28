import { describe, expect, it } from "vitest";
import { GRID_M, GroundProbe } from "../lib/cruise/ground";
import { LANE_OFFSET, ROAD_HALF, rightOf, surfaceY } from "../lib/cruise/road";
import { Landscape, RoadDistance, WILD_M } from "../lib/cruise/terrain";
import { tileJob } from "../lib/cruise/tileJob";
import { sampleFarPoint, tileHeight } from "../lib/cruise/tileSample";
import { TileBuilder } from "../lib/cruise/tileWorker";

describe("cruise ground probe", () => {
  const land = new Landscape(21);
  const probe = new GroundProbe(land);

  it("stands on the road's banked surface on the road, and knows where along it it is", () => {
    for (const s of [1500, 2400, 3333]) {
      const p = land.road.at(s);
      const [rx, rz] = rightOf(p.heading);
      const f = probe.at(p.x + rx * LANE_OFFSET, p.z + rz * LANE_OFFSET);
      expect(f.road).toBe(true);
      expect(f.s).toBeCloseTo(s, 0);
      expect(f.d).toBeCloseTo(LANE_OFFSET, 1);
      expect(f.y).toBeCloseTo(surfaceY(p, LANE_OFFSET), 2);
    }
  });

  it("supports both highway lanes and the widening shoulders on hills", () => {
    for (const s of [7200, 7500, 9000, 12000, 17700]) {
      const p = land.road.at(s);
      const [rx, rz] = rightOf(p.heading);
      for (const d of [-p.halfWidth! + 0.6, -1.9, 1.9, p.halfWidth! - 0.6]) {
        const f = probe.at(p.x + rx * d, p.z + rz * d);
        expect(f.road).toBe(true);
        expect(f.y).toBeCloseTo(surfaceY(p, d), 2);
      }
      const f = probe.at(p.x + rx * (p.halfWidth! + 2), p.z + rz * (p.halfWidth! + 2));
      expect(f.road).toBe(false);
    }
  });

  it("matches the ground mesh at its lattice points, and is off the road away from it", () => {
    const p = land.road.at(2000);
    const [rx, rz] = rightOf(p.heading);
    const x = Math.round((p.x + rx * 80) / GRID_M) * GRID_M;
    const z = Math.round((p.z + rz * 80) / GRID_M) * GRID_M;
    const dist = new RoadDistance(land.road);
    dist.prepare(x - 10, z - 10, x + 10, z + 10, WILD_M);
    const [d, ry] = dist.terrainQuery(x, z);
    const f = probe.at(x, z);
    expect(f.road).toBe(false);
    expect(Math.abs(f.d)).toBeGreaterThan(ROAD_HALF + 20);
    expect(f.y).toBeCloseTo(land.ground(x, z, d, ry).y, 4);
  });

  it("matches worker cuts, shared border normals and plant footings on both cell triangles", () => {
    const land = new Landscape(4242);
    land.road.ensure(10000);
    const probe = new GroundProbe(land);
    const p = land.road.at(5900);
    const [rx, rz] = rightOf(p.heading);
    const ix = Math.floor((p.x + rx * 96) / 160), iz = Math.floor((p.z + rz * 96) / 160);
    const worker = new TileBuilder();
    const job = tileJob(land.seed, land.road.samples, ix, iz);
    const tile = worker.build({ id: 1, job })!;
    const next = worker.build({ id: 2, job: { ...job, ix: ix + 1 } })!;
    const cells = 160 / GRID_M, stride = cells + 3;
    for (let j = 0; j < stride; j++) {
      for (let i = 0; i < stride; i++) {
        const k = j * stride + i;
        const x = ix * 160 + (i - 1) * GRID_M, z = iz * 160 + (j - 1) * GRID_M;
        expect(tile.hs[k]).toBe(probe.groundY(x, z).y);
        if (i >= cells) expect(tile.hs[k]).toBe(next.hs[k - cells]);
        if (i > 0 && j > 0 && i <= cells && j <= cells) {
          for (const u of [0.25, 0.75]) {
            expect(tileHeight(tile.hs, k, stride, u, 0.5)).toBe(probe.groundY(x + u * GRID_M, z + GRID_M / 2).y);
          }
        }
      }
    }
  }, 60_000);

  it("filters small channels while retaining the same distant ridges on both threads", () => {
    const land = new Landscape(4242);
    land.road.ensure(10000);
    const p = land.road.at(5900);
    const step = 50, size = 41;
    const ix = Math.floor(p.x / step) - 20, iz = Math.floor(p.z / step) - 20;
    const job = tileJob(land.seed, land.road.samples, ix, iz);
    const points = new Int32Array(2 * size * size);
    const expected = new Float32Array(4 * size * size);
    const dist = new RoadDistance(land.road);
    dist.prepare(ix * step, iz * step, (ix + size) * step, (iz + size) * step, WILD_M);
    const q: [number, number] = [0, 0];
    let difference = 0, maxHeightGap = 0, sharedPoints = 0;
    for (let k = 0; k < size * size; k++) {
      const x = ix + k % size, z = iz + Math.floor(k / size);
      points[2 * k] = x;
      points[2 * k + 1] = z;
      sampleFarPoint(land, dist, x * step, z * step, step, expected, 4 * k, q);
      // Beyond the coarse shoulder setback, only filtered relief should differ.
      if (q[0] >= 400) {
        const height = land.height(x * step, z * step, q[0], q[1], GRID_M, dist.lastS);
        maxHeightGap = Math.max(maxHeightGap, Math.abs(height - expected[4 * k]));
        sharedPoints++;
      }
      const near = land.ridge(x * step, z * step, GRID_M);
      const far = land.ridge(x * step, z * step, step);
      difference = Math.max(difference, Math.abs(near - far));
    }
    expect(sharedPoints).toBeGreaterThan(0);
    expect(maxHeightGap).toBeLessThan(7);
    expect(difference).toBeGreaterThan(0.5);
    expect(difference).toBeLessThan(7);
    const worker = new TileBuilder().buildFar({ id: 3, far: true, job, step, size, points })!;
    expect(worker.data).toEqual(expected);
  }, 60_000);

  it("is continuous: no steps between neighbouring points", () => {
    const p = land.road.at(2600);
    let prev = probe.at(p.x + 30, p.z + 30).y;
    for (let k = 1; k < 400; k++) {
      const y = probe.at(p.x + 30 + k * 0.25, p.z + 30 + k * 0.1).y;
      expect(Math.abs(y - prev)).toBeLessThan(0.5);
      prev = y;
    }
  });
});
