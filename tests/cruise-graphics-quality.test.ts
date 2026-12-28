import { describe, expect, it } from "vitest";
import { DEFAULTS, PRESETS, graphicsOf, presetOf, presetPatch, restoreSettings, type Settings } from "../components/cruise/settings";
import { RANGES } from "../components/cruise/world";
import { FRAME_CEILING_MS, GPU_BUDGET_MS, TIERS, hasHeadroom, resolveQuality } from "../lib/cruise/graphicsQuality";

const preset = (id: string): Settings => ({ ...DEFAULTS, ...presetPatch(id) });

describe("existing presets", () => {
  it("keeps every preset field", () => {
    expect(PRESETS.map((p) => [p.id, p.q])).toEqual([
      ["low", { scale: "75", distance: "near", vegetation: "low", shadows: "off", bloom: false, clouds: true }],
      ["medium", { scale: "auto", distance: "medium", vegetation: "high", shadows: "on", bloom: true, clouds: true }],
      ["high", { scale: "auto", distance: "far", vegetation: "high", shadows: "on", bloom: true, clouds: true }],
      ["ultra", { scale: "100", distance: "extreme", vegetation: "high", shadows: "high", bloom: true, clouds: true }],
    ]);
  });

  it("keeps the ranges, densities and motion blur rule", () => {
    expect(RANGES).toMatchObject({
      near: { ring: 3, trees: 2, grass: 1.2, far: 44 },
      medium: { ring: 4, trees: 3, grass: 1.6, far: 64 },
      far: { ring: 5, trees: 4, grass: 2, far: 84 },
      extreme: { ring: 7, trees: 5, grass: 2.4 },
    });
    expect((["low", "medium", "high"] as const).map((vegetation) => graphicsOf({ ...DEFAULTS, vegetation }).range.density)).toEqual([0.45, 0.7, 1]);
    expect((["near", "medium", "far", "extreme"] as const).map((distance) => graphicsOf({ ...DEFAULTS, distance }).motionBlur)).toEqual([false, false, true, true]);
    expect(graphicsOf(preset("low"))).toMatchObject({ scale: 0.75, shadows: "off", bloom: false, clouds: true });
    expect(graphicsOf(preset("ultra"))).toMatchObject({ scale: 1, shadows: "high", bloom: true });
  });
});

describe("quality tiers", () => {
  it("resolves each preset to its own tier's table", () => {
    expect(["low", "medium", "high", "ultra"].map((id) => resolveQuality(preset(id)))).toEqual([
      { tier: "low", clouds: "dome", surfaceDetail: "basic", planarReflections: "off", volumetrics: "off", colorGrade: "lighting", bloom: "off" },
      { tier: "medium", clouds: "layered", surfaceDetail: "standard", planarReflections: "off", volumetrics: "off", colorGrade: "lighting", bloom: "compact" },
      { tier: "high", clouds: "quarter", surfaceDetail: "high", planarReflections: "half", volumetrics: "quarter", colorGrade: "fused", bloom: "standard" },
      { tier: "ultra", clouds: "half", surfaceDetail: "high", planarReflections: "half", volumetrics: "quarter-enhanced", colorGrade: "fused", bloom: "enhanced" },
    ]);
    expect(Object.keys(TIERS)).toEqual(["low", "medium", "high", "ultra"]);
  });

  it("resolves custom settings from distance and quality choices", () => {
    expect(resolveQuality({ ...preset("ultra"), fov: 70, scale: "50", clouds: false }).tier).toBe("ultra");
    expect(resolveQuality({ ...preset("ultra"), shadows: "off" }).tier).toBe("high");
    expect(resolveQuality({ ...preset("ultra"), shadows: "off", vegetation: "low" }).tier).toBe("medium");
    expect(resolveQuality({ ...preset("low"), distance: "near" }).tier).toBe("low");
  });

  it("lets explicit choices override the tier", () => {
    const off = resolveQuality({ ...preset("ultra"), surfaceDetail: "off", planarReflections: "off", volumetrics: "off", colorGrade: "off", bloom: false });
    expect(off).toEqual({ tier: "ultra", clouds: "half", surfaceDetail: "basic", planarReflections: "off", volumetrics: "off", colorGrade: "off", bloom: "off" });
    expect(resolveQuality({ ...preset("low"), bloom: true }).bloom).toBe("compact");
  });

  it("restores automatic choices when a preset is picked, without breaking preset matching", () => {
    expect(presetPatch("high")).toMatchObject({ surfaceDetail: "auto", planarReflections: "auto", volumetrics: "auto", colorGrade: "auto" });
    expect(presetOf({ ...preset("high"), volumetrics: "off" })).toBe("high");
  });

  it("only allows an addition that fits the measured GPU budget", () => {
    expect(FRAME_CEILING_MS).toBeCloseTo(16.67);
    expect(GPU_BUDGET_MS).toBe(14.5);
    expect(hasHeadroom(12, 2)).toBe(true);
    expect(hasHeadroom(13, 2)).toBe(false);
    expect(hasHeadroom(null, 0)).toBe(false);
  });
});

describe("saved settings", () => {
  it("gives an old save the automatic defaults and keeps what it chose", () => {
    const s = restoreSettings({ distance: "far", bloom: false, shake: false, autoGears: false, camera: "bonnet", somethingElse: 3 });
    expect(s).toMatchObject({ distance: "far", bloom: false, shake: false, gears: "manual", camera: "hood", somethingElse: 3 });
    expect(s).toMatchObject({ surfaceDetail: "auto", planarReflections: "auto", volumetrics: "auto", colorGrade: "auto" });
    expect("autoGears" in s).toBe(false);
  });

  it("replaces invalid feature values and keeps valid ones", () => {
    const s = restoreSettings({ surfaceDetail: "ultra", planarReflections: null, volumetrics: "off", colorGrade: 4 });
    expect(s).toMatchObject({ surfaceDetail: "auto", planarReflections: "auto", volumetrics: "off", colorGrade: "auto" });
  });

  it("falls back to the defaults for something that is not an object", () => {
    for (const bad of [null, 4, "x", []]) expect(restoreSettings(bad)).toEqual(DEFAULTS);
  });
});
