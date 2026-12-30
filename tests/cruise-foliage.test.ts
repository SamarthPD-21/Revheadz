import { describe, expect, it } from "vitest";
import { FOLIAGE_BOUNDS_MARGIN, MAX_FOLIAGE_DISPLACEMENT, foliageTransmission, impostorSeasonRow, leafFlutter, wetFoliageScale, windGust, windSwayFactor } from "../lib/cruise/foliage";
import { sceneryLod } from "../components/cruise/impostors";

describe("cruise foliage", () => {
  it("keeps gusts continuous and deterministic for the same phase", () => {
    const a = windGust(1.2, 100, -40);
    const b = windGust(1.2, 100, -40);
    const c = windGust(1.21, 100, -40);
    expect(a).toBe(b);
    expect(Math.abs(a - c)).toBeLessThan(0.05);
    expect(a).toBeGreaterThanOrEqual(0);
    expect(a).toBeLessThanOrEqual(1);
  });

  it("gates fast gust layer on low quality like the shader", () => {
    const low = windGust(1.2, 100, -40, 0.82, 0.57, 0);
    const high = windGust(1.2, 100, -40, 0.82, 0.57, 1);
    expect(low).toBeGreaterThanOrEqual(0);
    expect(low).toBeLessThanOrEqual(1);
    expect(high).toBeGreaterThanOrEqual(0);
    expect(high).toBeLessThanOrEqual(1);
    const dirX = 0.82, dirZ = 0.57;
    const d1 = 100 * dirX + -40 * dirZ;
    const slow = 0.5 + 0.5 * Math.sin(d1 * 0.018 + 1.2 * 0.55);
    const fast = 0.5;
    const travel = 0.5 + 0.5 * Math.sin(d1 * 0.006 - 1.2 * 0.22);
    const v = slow * 0.6 + fast * 0.2 + travel * 0.2;
    const t = Math.max(0, Math.min(1, (v - 0.15) / (0.95 - 0.15)));
    const expected = t * t * (3 - 2 * t);
    expect(low).toBeCloseTo(expected, 5);
    expect(Math.abs(low - high)).toBeGreaterThan(0);
  });

  it("anchors trunk motion and bounds maximum displacement", () => {
    expect(windSwayFactor(0.2, 0.8, 0.035, 2.6, 1)).toBe(0);
    expect(windSwayFactor(0.8, 0.8, 0.035, 2.6, 1)).toBe(0);
    const tip = windSwayFactor(7, 0.8, 0.035, 2.6, 1);
    expect(tip).toBeGreaterThan(0);
    expect(tip).toBeLessThanOrEqual(MAX_FOLIAGE_DISPLACEMENT);
    expect(leafFlutter(0.5, 0.8, 1, 0.3, 1)).toBe(0);
    expect(Math.abs(leafFlutter(5, 0.8, 1, 0.3, 1))).toBeGreaterThan(0);
  });

  it("suppresses leaf transmission at night and keeps it illumination dependent", () => {
    const day = foliageTransmission(0.8, 1, 0.7, 0, 0, 1);
    const night = foliageTransmission(0.8, 1, 0.7, 0, 1, 1);
    const shaded = foliageTransmission(0.8, 0, 0.7, 0, 0, 1);
    expect(day).toBeGreaterThan(0.05);
    expect(night).toBe(0);
    expect(shaded).toBe(0);
  });

  it("darkens foliage response in wet weather", () => {
    expect(wetFoliageScale(0)).toBe(1);
    expect(wetFoliageScale(1)).toBeLessThan(0.85);
    expect(wetFoliageScale(1)).toBeGreaterThan(0.6);
  });

  it("maps seasonal atlas rows with stable indexing", () => {
    // row = 7 - (season * 2 + variety)
    expect(impostorSeasonRow(0, 0)).toBe(7); // spring A
    expect(impostorSeasonRow(0, 1)).toBe(6); // spring B
    expect(impostorSeasonRow(1, 0)).toBe(5); // summer A
    expect(impostorSeasonRow(2, 1)).toBe(2); // autumn B
    expect(impostorSeasonRow(3, 0)).toBe(1); // winter A
    expect(impostorSeasonRow(3, 1)).toBe(0); // winter B
  });

  it("keeps complementary LOD coverage across the transition band", () => {
    for (const detailed of [false, true]) {
      const [start, end] = sceneryLod(detailed);
      expect(start).toBeLessThan(end);
      expect(end - start).toBe(12);
      expect(start).toBeGreaterThan(0);
    }
  });

  it("expands bounds by at least the actual maximum displacement", () => {
    expect(FOLIAGE_BOUNDS_MARGIN).toBeGreaterThanOrEqual(MAX_FOLIAGE_DISPLACEMENT);
    expect(FOLIAGE_BOUNDS_MARGIN).toBeGreaterThan(4);
  });
});
