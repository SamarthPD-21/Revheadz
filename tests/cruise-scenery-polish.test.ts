import { describe, expect, it } from "vitest";
import { impostorViews, sceneryDensity } from "../lib/cruise/scenery";
import { ABUTMENT_START, BRIDGE_GAP, abutmentBlend, vergeHeight, vergeSection } from "../lib/cruise/verge";
import { Landscape } from "../lib/cruise/terrain";

describe("scenery coverage", () => {
  it("wraps adjacent views and preserves their weights across every seam", () => {
    for (let frame = -16; frame <= 16; frame++) {
      const angle = frame * Math.PI / 4;
      const [a, b, weight] = impostorViews(angle + Math.PI / 8);
      expect(a).toBe((frame % 8 + 8) % 8);
      expect(b).toBe((a + 1) % 8);
      expect(weight).toBeCloseTo(0.5, 10);
      const before = impostorViews(angle - 1e-7), after = impostorViews(angle + 1e-7);
      expect(before[1]).toBe(after[0]);
      expect(before[2]).toBeGreaterThan(0.99999);
      expect(after[2]).toBeLessThan(0.00001);
    }
  });

  it("thins continuously through tile distances without changing close density", () => {
    for (const reach of [400, 560, 720, 1040]) {
      expect(sceneryDensity(0, reach)).toBe(1);
      expect(sceneryDensity(160, reach)).toBe(1);
      expect(sceneryDensity(reach, reach)).toBe(0);
      let previous = 1;
      for (let distance = 0; distance <= reach + 100; distance += 0.25) {
        const density = sceneryDensity(distance, reach);
        expect(density).toBeLessThanOrEqual(previous);
        expect(density).toBeGreaterThanOrEqual(0);
        expect(previous - density).toBeLessThan(0.004);
        previous = density;
      }
      for (const seam of [160, 320, 480, 640]) {
        expect(Math.abs(sceneryDensity(seam - 1e-5, reach) - sceneryDensity(seam + 1e-5, reach))).toBeLessThan(1e-6);
      }
    }
  });
});

describe("bridge approaches", () => {
  it("eases into the abutment without a step or a sharp endpoint derivative", () => {
    expect(abutmentBlend(1)).toBe(0);
    expect(abutmentBlend(BRIDGE_GAP + 1)).toBe(1);
    expect(abutmentBlend((ABUTMENT_START + BRIDGE_GAP) / 2)).toBe(0.5);
    expect(abutmentBlend(ABUTMENT_START + 0.0001)).toBeLessThan(1e-6);
    expect(1 - abutmentBlend(BRIDGE_GAP - 0.0001)).toBeLessThan(1e-6);
    const p = new Landscape(21).road.at(1500);
    for (const side of [-1, 1] as const) {
      let previous = vergeSection(p, side, () => p.y - 12, 0);
      for (let clearance = ABUTMENT_START; clearance <= BRIDGE_GAP; clearance += 0.002) {
        const section = vergeSection(p, side, () => p.y - 12, abutmentBlend(clearance));
        expect(section).toHaveLength(8);
        for (let i = 0; i < section.length; i++) {
          expect(Math.abs(section[i][0] - previous[i][0])).toBeLessThan(0.04);
          expect(Math.abs(section[i][1] - previous[i][1])).toBeLessThan(0.05);
          expect(Number.isFinite(vergeHeight(section, section[i][0]))).toBe(true);
        }
        previous = section;
      }
      const ground = (x: number, z: number) => p.y - 12 + Math.sin(x * 0.1) + Math.cos(z * 0.1);
      for (const clearance of [ABUTMENT_START, 9, 10, 11, BRIDGE_GAP - 0.001]) {
        const profile = vergeSection(p, side, ground, abutmentBlend(clearance));
        const toe = profile.at(-1)!;
        const rx = -Math.sin(p.heading), rz = Math.cos(p.heading);
        expect(toe[1]).toBeCloseTo(ground(p.x + rx * toe[0], p.z + rz * toe[0]) - 0.08);
      }
      const deck = vergeSection(p, side, () => p.y - 12, true);
      expect(deck.at(-1)![0]).toBe(deck[1][0]);
      expect(deck[1][1] - deck.at(-1)![1]).toBeCloseTo(0.68);
    }
  }, 60_000);
});
