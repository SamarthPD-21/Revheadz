import { describe, expect, it } from "vitest";
import { FILL_SLOPE, ROCK_SLOPE, SHOULDER_M, earthworkHeight, Landscape, RoadDistance, WILD_M } from "../lib/cruise/terrain";
import { sampleFarPoint, tileHeight } from "../lib/cruise/tileSample";
import { rightOf, surfaceY, sectionDrop } from "../lib/cruise/road";
import { BRIDGE_GAP, bridgeAt, roadTerrainY } from "../lib/cruise/verge";
import { GroundProbe } from "../lib/cruise/ground";

describe("natural road earthworks", () => {
  it("bounds soil, fill and rock angles and eases both ends into the land", () => {
    for (const delta of [-12, -8, -1, 1, 8, 12, 18, 24, 35.9, 36, 64, 120, 280]) {
      for (const rock of [false, true]) {
        const limit = rock && delta > 12 ? ROCK_SLOPE : FILL_SLOPE;
        let previous = earthworkHeight(delta, 0, 15, 15, rock);
        let peak = 0;
        for (let d = 15.25; d <= 2000; d += 0.25) {
          const y = earthworkHeight(delta, 0, d, 15, rock);
          peak = Math.max(peak, Math.abs(y - previous) / 0.25);
          expect(y).toBeGreaterThanOrEqual(Math.min(0, delta));
          expect(y).toBeLessThanOrEqual(Math.max(0, delta));
          previous = y;
        }
        expect(peak).toBeLessThanOrEqual(limit + 1e-6);
        expect(previous).toBeCloseTo(delta, 6);
        expect(earthworkHeight(delta, 0, 15.001, 15, rock)).toBeCloseTo(0, 5);
      }
    }
  }, 60_000);

  it("rises through a tall rock face without flat treads, including the deepest gullies", () => {
    for (const depth of [135, 155, 175, 280]) {
      for (const offset of [-18, 0, 18]) {
        let previous = 0, minGrade = Infinity, maxGrade = 0;
        for (let d = 15.25; d <= 1000 && previous < depth * 0.95; d += 0.25) {
          const y = earthworkHeight(depth, 0, d, 15, true, offset);
          const grade = (y - previous) / 0.25;
          if (previous > depth * 0.05) minGrade = Math.min(minGrade, grade);
          maxGrade = Math.max(maxGrade, grade);
          previous = y;
        }
        expect(previous).toBeGreaterThanOrEqual(depth * 0.95);
        expect(minGrade).toBeGreaterThan(0.15);
        expect(maxGrade).toBeLessThanOrEqual(ROCK_SLOPE);
      }
    }
  });

  it("stays continuous in cut depth and distance from the toe through the crest", () => {
    const e = 0.0001;
    for (const delta of [12, 18, 24, 28, 32, 36, 40, 48, 80, 175]) {
      for (let d = 15; d <= 420; d++) {
        expect(Math.abs(earthworkHeight(delta + e, 0, d, 15, true) - earthworkHeight(delta - e, 0, d, 15, true))).toBeLessThan(0.005);
        expect(Math.abs(earthworkHeight(delta, 0, d + e, 15, true) - earthworkHeight(delta, 0, d - e, 15, true))).toBeLessThan(2 * e * ROCK_SLOPE);
      }
    }
  });

  it("varies the deep cuts along the road without breaking up the climb", () => {
    const land = new Landscape(4242);
    land.road.ensure(10000);
    let low = Infinity, high = -Infinity, peak = 0, shallowest = Infinity;
    for (let s = 5500; s <= 6400; s += 20) {
      const p = land.road.at(s);
      const [rx, rz] = rightOf(p.heading);
      for (const side of [-1, 1]) {
        let previous = 0;
        for (let d = 32; d <= 128; d += 4) {
          const x = p.x + rx * d * side, z = p.z + rz * d * side;
          if (land.naturalHeight(x, z, d, s) - p.y < 120) {
            previous = 0;
            continue;
          }
          const rise = land.height(x, z, d, p.y, 4, s) - p.y;
          if (d === 100) {
            low = Math.min(low, rise);
            high = Math.max(high, rise);
          }
          if (previous) {
            peak = Math.max(peak, (rise - previous) / 4);
            shallowest = Math.min(shallowest, (rise - previous) / 4);
          }
          previous = rise;
        }
      }
    }
    expect(high - low).toBeGreaterThan(4);
    expect(shallowest).toBeGreaterThan(0.1);
    expect(peak).toBeLessThanOrEqual(ROCK_SLOPE);
  }, 60_000);

  it("keeps the full formation clear and matches the mesh lattice through both districts", () => {
    for (const seed of [7, 21, 97, 4242]) {
      const land = new Landscape(seed);
      land.road.ensure(36000);
      const probe = new GroundProbe(land);
      const dist = new RoadDistance(land.road);
      for (let s = 200; s < 36000; s += 377) {
        const p = land.road.at(s);
        const [rx, rz] = rightOf(p.heading);
        dist.prepare(p.x - 50, p.z - 50, p.x + 50, p.z + 50, WILD_M);
        for (let d = -p.halfWidth! - 1.8; d <= p.halfWidth! + 1.8; d += 1.5) {
          const x = p.x + rx * d, z = p.z + rz * d;
          expect(probe.groundY(x, z).y).toBeLessThan(surfaceY(p, d) + sectionDrop(d, p.halfWidth));
        }
        const x = Math.round((p.x + rx * 60) / 4) * 4;
        const z = Math.round((p.z + rz * 60) / 4) * 4;
        const [distance, y] = dist.terrainQuery(x, z);
        expect(probe.groundY(x, z).y).toBeCloseTo(land.ground(x, z, distance, y, 4, dist.lastS, dist.lastD).y, 4);
      }
    }
  }, 60_000);

  it("keeps coarse triangles below the road centre and both shoulder edges", () => {
    const step = 50, heights = new Float32Array(4), point = new Float32Array(4);
    const q: [number, number] = [0, 0];
    for (const seed of [7, 21, 97, 4242]) {
      const land = new Landscape(seed);
      land.road.ensure(36000);
      const dist = new RoadDistance(land.road);
      for (let s = 200; s < 36000; s += 377) {
        const p = land.road.at(s);
        const [rx, rz] = rightOf(p.heading);
        const edge = p.halfWidth! + SHOULDER_M;
        dist.prepare(p.x - 80, p.z - 80, p.x + 80, p.z + 80, WILD_M);
        for (const d of [-edge, 0, edge]) {
          const x = p.x + rx * d, z = p.z + rz * d;
          const x0 = Math.floor(x / step) * step, z0 = Math.floor(z / step) * step;
          for (let i = 0; i < 4; i++) {
            sampleFarPoint(land, dist, x0 + (i % 2) * step, z0 + (i >> 1) * step, step, point, 0, q);
            heights[i] = point[0];
          }
          const y = tileHeight(heights, 0, 2, (x - x0) / step, (z - z0) / step);
          expect(y).toBeLessThan(surfaceY(p, d) + sectionDrop(d, p.halfWidth));
        }
      }
    }
  }, 60_000);

  it("shares heights and gradients where distant tiles meet broad earthworks", () => {
    const land = new Landscape(21);
    land.road.ensure(36000);
    for (const s of [1500, 7200, 9000, 12000, 27000]) {
      const p = land.road.at(s);
      const [rx, rz] = rightOf(p.heading);
      for (const offset of [200, 450, 800, 1200, 1900, 2100]) {
        const x = Math.round((p.x + rx * offset) / 160) * 160;
        const z = Math.round((p.z + rz * offset) / 160) * 160;
        const a = new RoadDistance(land.road), b = new RoadDistance(land.road);
        a.prepare(x - 160, z, x, z + 160, WILD_M);
        b.prepare(x, z, x + 160, z + 160, WILD_M);
        for (const dx of [-4, 0, 4]) {
          const [ad, ay] = a.terrainQuery(x + dx, z + 80);
          const ah = land.height(x + dx, z + 80, ad, ay, 4, a.lastS);
          const [bd, by] = b.terrainQuery(x + dx, z + 80);
          expect(land.height(x + dx, z + 80, bd, by, 4, b.lastS)).toBeCloseTo(ah, 7);
        }
      }
    }
  }, 60_000);

  it("finds the same road samples in sparse wide searches and small local searches", () => {
    const road = new Landscape(7).road;
    road.ensure(18000);
    for (const reach of [32, 160, 2000]) {
      const p = road.at(7200);
      const x0 = Math.floor((p.x - reach) / 32), x1 = Math.floor((p.x + reach) / 32);
      const z0 = Math.floor((p.z - reach) / 32), z1 = Math.floor((p.z + reach) / 32);
      const expected: number[] = [];
      for (let i = 0; i < road.samples; i += 4) {
        const [x, , z] = road.sample(i);
        if (Math.floor(x / 32) >= x0 && Math.floor(x / 32) <= x1 && Math.floor(z / 32) >= z0 && Math.floor(z / 32) <= z1) expected.push(i);
      }
      expect(road.samplesNear(p.x - reach, p.z - reach, p.x + reach, p.z + reach, 4)).toEqual(expected);
    }
  });

  it("fills modest dry gaps and bridges deep gaps or water", () => {
    const p = { x: 0, y: 30, z: 0, heading: 0, curvature: 0, grade: 0, halfWidth: 4.2, s: 1000 };
    expect(BRIDGE_GAP).toBe(12);
    expect(bridgeAt(p, () => 22)).toBe(false);
    expect(bridgeAt(p, () => 17)).toBe(true);
    expect(bridgeAt({ ...p, y: 2 }, () => -0.1)).toBe(true);
    const land = new Landscape(21);
    for (let s = 0; s < 18000; s += 100) {
      const point = land.road.at(s);
      expect(roadTerrainY(point, (x, z) => land.hills(x, z), 0, (x, z) => land.supportHeight(x, z))).toBeCloseTo(land.naturalHeight(point.x, point.z, 0, s), 8);
    }
  });
});

it("keeps hillside heights continuous when the nearest hairpin changes", () => {
  const land = new Landscape(21);
  land.road.ensure(36000);
  for (const s of [4500, 7000, 9500, 27000]) {
    const p = land.road.at(s);
    for (let dx = -900; dx <= 900; dx += 50) {
      for (let dz = -900; dz <= 900; dz += 50) {
        const x = p.x + dx, z = p.z + dz;
        expect(land.naturalHeight(x, z, 300, 4500)).toBe(land.naturalHeight(x, z, 300, 9500));
        const a = land.naturalHeight(x - 0.001, z, 300, 4500);
        const b = land.naturalHeight(x + 0.001, z, 300, 9500);
        expect(Math.abs(a - b)).toBeLessThan(0.005);
      }
    }
  }
}, 60_000);

it("updates cached hillside support identically to a fresh world after road growth", () => {
  const a = new Landscape(21), b = new Landscape(21);
  a.road.ensure(5000);
  const p = a.road.at(4800);
  for (let x = p.x - 400; x < p.x + 400; x += 128) a.supportHeight(x, p.z);
  a.road.ensure(18000); b.road.ensure(18000);
  for (let x = p.x - 400; x < p.x + 400; x += 128) {
    expect(a.supportHeight(x, p.z)).toBe(b.supportHeight(x, p.z));
  }
});

it("has no height steps where neighbouring hairpin distance fields meet", () => {
  const land = new Landscape(21);
  land.road.ensure(36000);
  const p = land.road.at(7000), dist = new RoadDistance(land.road);
  dist.prepare(p.x - 1000, p.z - 1000, p.x + 1000, p.z + 1000, WILD_M);
  const q: [number, number] = [0, 0];
  let seams = 0;
  for (let z = p.z - 900; z <= p.z + 900; z += 50) {
    for (let x = p.x - 900; x <= p.x + 900; x += 50) {
      dist.terrainQuery(x, z, q);
      const before = dist.lastS;
      dist.terrainQuery(x + 50, z, q);
      if (Math.abs(dist.lastS - before) < 300) continue;
      let lo = x, hi = x + 50;
      for (let i = 0; i < 20; i++) {
        const mid = (lo + hi) / 2;
        dist.terrainQuery(mid, z, q);
        if (Math.abs(dist.lastS - before) < 150) lo = mid;
        else hi = mid;
      }
      dist.terrainQuery(lo, z, q);
      const a = land.height(lo, z, q[0], q[1], 4, dist.lastS);
      dist.terrainQuery(hi, z, q);
      const b = land.height(hi, z, q[0], q[1], 4, dist.lastS);
      expect(Math.abs(a - b), `x=${lo}, z=${z}`).toBeLessThan(0.05);
      seams++;
    }
  }
  expect(seams).toBeGreaterThan(0);
}, 60_000);
