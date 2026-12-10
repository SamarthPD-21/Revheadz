import { expect, it } from "vitest";
import { Landscape, RoadDistance } from "../lib/cruise/terrain";
import { STEP } from "../lib/cruise/road";
import { mulberry32 } from "../lib/cruise/noise";

it("matches exhaustive segment projection across wide boxes, gaps and repeated road passes", () => {
  const random = mulberry32(832);
  for (const seed of [7, 21, 97]) {
    const land = new Landscape(seed);
    land.road.ensure(36000);
    const dist = new RoadDistance(land.road);
    const q: [number, number] = [0, 0];
    for (const s of [1500, 9000, 27000]) {
      const centre = land.road.at(s);
      for (const reach of [32, 2000]) {
        dist.prepare(centre.x - 160, centre.z - 160, centre.x + 160, centre.z + 160, reach);
        const pts = (dist as unknown as { pts: Float64Array }).pts;
        for (let query = 0; query < 120; query++) {
          const x = centre.x + (random() - 0.5) * 6000;
          const z = centre.z + (random() - 0.5) * 6000;
          let best = Infinity, expectedY = 0, expectedS = 0;
          for (let k = 0; k < pts.length; k += 4) {
            const d = (x - pts[k]) ** 2 + (z - pts[k + 2]) ** 2;
            if (d < best) { best = d; expectedY = pts[k + 1]; expectedS = pts[k + 3] * STEP; }
          }
          for (let k = 0; k + 4 < pts.length; k += 4) {
            if (pts[k + 7] !== pts[k + 3] + 1) continue;
            const dx = pts[k + 4] - pts[k], dz = pts[k + 6] - pts[k + 2];
            const t = Math.max(0, Math.min(1, ((x - pts[k]) * dx + (z - pts[k + 2]) * dz) / (dx * dx + dz * dz)));
            const d = (x - pts[k] - t * dx) ** 2 + (z - pts[k + 2] - t * dz) ** 2;
            if (d < best) {
              best = d; expectedY = pts[k + 1] + t * (pts[k + 5] - pts[k + 1]);
              expectedS = (pts[k + 3] + t) * STEP;
            }
          }
          dist.query(x, z, q);
          expect(q[0]).toBeCloseTo(Math.sqrt(best), 8);
          expect(q[1]).toBeCloseTo(expectedY, 8);
          expect(dist.lastS).toBeCloseTo(expectedS, 8);
        }
      }
    }
    dist.prepare(1e7, 1e7, 1e7 + 160, 1e7 + 160, 32);
    expect(dist.query(1e7, 1e7)).toEqual([Infinity, 0]);
    expect(dist.lastIndex).toBe(-1);
  }
}, 60_000);
