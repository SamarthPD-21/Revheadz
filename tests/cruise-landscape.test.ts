import { describe, expect, it } from "vitest";
import { Landscape } from "../lib/cruise/terrain";
import { highwayAt, rightOf, surfaceY, mountainAt } from "../lib/cruise/road";
import { GroundProbe } from "../lib/cruise/ground";

describe("cruise landscape", () => {
  it("blends cuts and fills into broad banks without disturbing the road bed", () => {
    for (const seed of [1, 3, 7, 21, 52, 97]) {
      const land = new Landscape(seed);
      for (let s = 1000; s < 18000; s += 431) {
        const p = land.road.at(s);
        const [rx, rz] = rightOf(p.heading);
        for (const side of [-1, 1]) {
          let previous = land.ground(p.x, p.z, 0, p.y, 4, s, 0).y;
          let previousRaised = p.y - land.hills(p.x, p.z) > 2;
          for (let d = 8; d <= 180; d += 2) {
            const g = land.ground(p.x + rx * d * side, p.z + rz * d * side, d, p.y, 4, s, d * side);
            expect(Number.isFinite(g.y)).toBe(true);
            const raised = p.y - land.hills(p.x + rx * d * side, p.z + rz * d * side) > 2;
            // High spans leave natural ground below the deck; graded banks stay gentle.
            if (d <= 30 && mountainAt(s) === 0 && !raised && !previousRaised) expect(Math.abs(g.y - previous)).toBeLessThan(2 * Math.tan(50 * Math.PI / 180));
            previous = g.y;
            previousRaised = raised;
          }
        }
      }
    }
  }, 60_000);

  it("has repeatable groves, open land, shorelines and mountain country", () => {
    const a = new Landscape(21);
    const b = new Landscape(21);
    let open = 0, forest = 0, water = 0, mountain = 0;
    for (let x = -12000; x <= 12000; x += 400) {
      for (let z = -12000; z <= 12000; z += 400) {
        const g = a.ground(x, z, 1000, 50);
        if (g.trees < 0.01) open++;
        if (g.trees > 0.2) forest++;
        if (g.y < 0) water++;
        if (g.y > 240) mountain++;
        if (x % 2000 === 0 && z % 2000 === 0) expect(g).toEqual(b.ground(x, z, 1000, 50));
      }
    }
    expect(open).toBeGreaterThan(100);
    expect(forest).toBeGreaterThan(100);
    expect(water).toBeGreaterThan(10);
    expect(mountain).toBeGreaterThan(10);
  });

  it.each([1, 3, 7, 21, 52, 97, 144, 999])("keeps tyre contact smooth through hills and all highway lanes for seed %s", (seed) => {
    let peak = 0;
    const land = new Landscape(seed);
    const probe = new GroundProbe(land);
    land.road.ensure(54500);
    for (let s = 500; s < 54000; s += 13) {
      const speed = (160 + 240 * highwayAt(s)) / 3.6;
      for (const lane of [-0.72, -0.24, 0.24, 0.72]) {
        const heights = [-1, 0, 1].map((ds) => {
          const p = land.road.at(s + ds);
          const d = p.halfWidth! * lane;
          const [rx, rz] = rightOf(p.heading);
          const f = probe.at(p.x + rx * d, p.z + rz * d);
          expect(f.road).toBe(true);
          expect(f.y).toBeCloseTo(surfaceY(p, d), 3);
          return f.y;
        });
        const acceleration = Math.abs(heights[2] - 2 * heights[1] + heights[0]) * speed * speed;
        peak = Math.max(peak, acceleration);
      }
    }
    expect(peak / 9.81).toBeLessThan(0.35);
  }, 60_000);
});
