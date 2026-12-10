import { describe, expect, it } from "vitest";
import { GroundProbe } from "../lib/cruise/ground";
import { Landscape } from "../lib/cruise/terrain";
import { rightOf, sectionDrop, surfaceY, highwayAt } from "../lib/cruise/road";
import { bridgeAt, vergeHeight, vergeSection } from "../lib/cruise/verge";
import { barrierAt, Barriers } from "../lib/cruise/barriers";

describe("road earthworks", () => {
  it("keeps the gravel shoulder gently sloped instead of dropping a metre", () => {
    for (const half of [4.2, 7.8]) {
      expect(sectionDrop(half + 1.8, half)).toBeCloseTo(-0.18);
      expect(sectionDrop(-half - 1.8, half)).toBeCloseTo(-0.18);
      expect(sectionDrop(half, half)).toBe(0);
    }
  });
  it("joins the shoulder and terrain in both districts without an exposed edge", () => {
    for (const seed of [21, 42, 87]) {
      const land = new Landscape(seed);
      land.road.ensure(30000);
      const probe = new GroundProbe(land);
      for (const s of [1500, 3333, 7200, 9200, 19000, 27000]) {
        const p = land.road.at(s);
        const [rx, rz] = rightOf(p.heading);
        for (const side of [-1, 1] as const) {
          const section = vergeSection(p, side, (x, z) => probe.groundY(x, z).y);
          const [edge, toe] = [section[0], section[section.length - 1]];
          expect(edge[1]).toBeCloseTo(surfaceY(p, edge[0]) + sectionDrop(edge[0], p.halfWidth), 6);
          const terrain = probe.groundY(p.x + rx * toe[0], p.z + rz * toe[0]).y;
          expect(toe[1]).toBeLessThan(terrain);
          expect(terrain - toe[1]).toBeLessThan(0.081);
          const next = land.road.at(s + 2);
          const [nx, nz] = rightOf(next.heading);
          const nextToe = vergeSection(next, side, (x, z) => probe.groundY(x, z).y).at(-1)!;
          for (const t of [0.25, 0.5, 0.75]) {
            const x = (p.x + rx * toe[0]) * (1 - t) + (next.x + nx * nextToe[0]) * t;
            const z = (p.z + rz * toe[0]) * (1 - t) + (next.z + nz * nextToe[0]) * t;
            const edgeY = toe[1] * (1 - t) + nextToe[1] * t;
            expect(edgeY - probe.groundY(x, z).y).toBeLessThan(0.03);
          }
          const d = side * barrierAt(s);
          const footing = probe.at(p.x + rx * d, p.z + rz * d);
          expect(Math.abs(footing.y - vergeHeight(section, d))).toBeLessThan(0.03);
        }
      }
    }
  });

  it("leaves air below a high deck and keeps its shoulder walkable", () => {
    let bridges = 0;
    for (const seed of [1, 21, 42, 87]) {
      const land = new Landscape(seed);
      land.road.ensure(18000);
      const probe = new GroundProbe(land);
      for (let s = 100; s < 18000; s += 200) {
        const p = land.road.at(s);
        if (!bridgeAt(p, (x, z) => land.hills(x, z), (x, z) => land.supportHeight(x, z))) continue;
        expect(p.y - probe.groundY(p.x, p.z).y).toBeGreaterThan(1.2);
        const section = vergeSection(p, 1, (x, z) => probe.groundY(x, z).y, true);
        expect(section.at(-1)![0]).toBe(section[1][0]);
        expect(section[1][1] - section.at(-1)![1]).toBeCloseTo(0.68);
        bridges++;
      }
    }
    expect(bridges).toBeGreaterThan(0);
  });

  it("chooses the same contextual barrier for the same seed", () => {
    const kinds = new Set<string>();
    for (const seed of [21, 42, 4242]) {
      const land = new Landscape(seed);
      const a = new Barriers(land), b = new Barriers(new Landscape(seed));
      for (let s = 0; s < 18000; s += 20) for (const side of [-1, 1] as const) {
        const kind = a.kind(s, side);
        expect(kind).toBe(b.kind(s, side));
        expect(kind === "none").toBe(!a.has(s, side));
        if (highwayAt(s) > 0.8 && a.has(s, side)) expect(kind).toBe("jersey");
        kinds.add(kind);
      }
    }
    expect(kinds).toEqual(new Set(["none", "steel", "jersey", "stone", "timber"]));
  }, 60_000);
});
