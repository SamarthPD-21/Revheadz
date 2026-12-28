import { describe, expect, it } from "vitest";
import { DEFAULTS, PRESETS, graphicsOf, presetOf, presetPatch, restoreSettings, type Settings } from "../components/cruise/settings";
import { RANGES } from "../components/cruise/world";
import { ADAPTIVE_JOBS, EFFECT_POLICIES, FeatureGovernor, FRAME_CEILING_MS, GOVERNOR, GPU_BUDGET_MS, SCENE_MSAA, TIERS, applyGovernor, hasHeadroom, resolveQuality } from "../lib/cruise/graphicsQuality";
import { GraphicsDiagnostics } from "../lib/cruise/graphicsDiagnostics";
import { packPlantBatches, selectPlantBatches, type BatchStats, type PlantCell } from "../lib/cruise/plantBatches";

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

  it("restores legacy saves while keeping custom combinations and unknown fields", () => {
    const s = restoreSettings({
      autoGears: true, camera: "cockpit", fps: "90", distance: "extreme", vegetation: "medium", shadows: "high",
      planarReflections: "off", volumetrics: "auto", unknownFeature: { kept: true },
    });
    expect(s).toMatchObject({ gears: "auto", camera: "hood", fps: "90", distance: "extreme", vegetation: "medium", shadows: "high", planarReflections: "off", volumetrics: "auto", unknownFeature: { kept: true } });
    expect("autoGears" in s).toBe(false);
  });

  it("replaces every malformed saved field with its default", () => {
    const s = restoreSettings({
      hour: "late", fov: Number.NaN, engineVolume: "loud", scale: "900", fps: "30", weather: "snow", season: "monsoon",
      distance: "everywhere", vegetation: "jungle", shadows: "extreme", gears: "paddle", headlights: "lasers",
      beam: "wide", steering: "wheel", bloom: "yes", clouds: null, shake: 1, adaptiveResolution: "on",
      aids: { abs: "sure", tc: false, esc: null },
      surfaceDetail: 12, planarReflections: true, volumetrics: {}, colorGrade: undefined,
      kept: 7,
    });
    expect(s).toMatchObject({
      hour: DEFAULTS.hour, fov: DEFAULTS.fov, engineVolume: DEFAULTS.engineVolume, scale: DEFAULTS.scale, fps: DEFAULTS.fps,
      weather: DEFAULTS.weather, season: DEFAULTS.season, distance: DEFAULTS.distance, vegetation: DEFAULTS.vegetation,
      shadows: DEFAULTS.shadows, gears: DEFAULTS.gears, headlights: DEFAULTS.headlights, beam: DEFAULTS.beam,
      steering: DEFAULTS.steering, bloom: DEFAULTS.bloom, clouds: DEFAULTS.clouds, shake: DEFAULTS.shake,
      adaptiveResolution: DEFAULTS.adaptiveResolution, aids: { abs: true, tc: false, esc: true },
      surfaceDetail: "auto", planarReflections: "auto", volumetrics: "auto", colorGrade: "auto", kept: 7,
    });
  });

  it("brings every automatic feature back when a preset is picked", () => {
    const custom: Settings = { ...preset("low"), surfaceDetail: "off", planarReflections: "off", volumetrics: "off", colorGrade: "off" };
    expect(presetOf(custom)).toBe("low");
    const patched = { ...custom, ...presetPatch("ultra") };
    expect(patched).toMatchObject({ ...PRESETS.find((p) => p.id === "ultra")!.q, ...{ surfaceDetail: "auto", planarReflections: "auto", volumetrics: "auto", colorGrade: "auto" } });
    expect(presetOf(patched)).toBe("ultra");
  });
});

describe("feature policies and timing hysteresis", () => {
  it("keeps scene multisampling fixed at four and out of the automatic levers", () => {
    expect(SCENE_MSAA).toBe(4);
    expect(ADAPTIVE_JOBS).not.toContain("samples" as never);
    expect(Object.keys(EFFECT_POLICIES)).toEqual(["clouds", "surfaceDetail", "planarReflections", "volumetrics", "colorGrade", "bloom"]);
    expect(Object.values(EFFECT_POLICIES).every((p) => typeof p.active === "boolean" && typeof p.adaptive === "boolean" && p.costMs >= 0)).toBe(true);
    expect(EFFECT_POLICIES.planarReflections).toMatchObject({ active: true, adaptive: true, floor: "off" });
  });

  it("lowers after sustained GPU pressure and restores only after sustained measured headroom", () => {
    const g = new FeatureGovernor(["planarReflections"]);
    expect(g.sample(GOVERNOR.reduceAfterMs + 0.5, 0.6)).toBe(0);
    expect(g.isLowered("planarReflections")).toBe(false);
    expect(g.sample(GOVERNOR.reduceAfterMs + 0.5, 0.5)).toBe(1);
    expect(g.isLowered("planarReflections")).toBe(true);
    expect(applyGovernor(TIERS.ultra, g).planarReflections).toBe("off");

    // a short dip is not enough, and headroom must cover the measured cost
    const calm = GOVERNOR.restoreBelowMs - 1;
    expect(g.sample(calm, 1)).toBe(1);
    expect(g.sample(calm, 1.9)).toBe(1);
    expect(g.sample(calm, 1.5)).toBe(0);
    expect(g.isLowered("planarReflections")).toBe(false);
  });

  it("does not change choices when GPU timing is missing", () => {
    const g = new FeatureGovernor(["planarReflections"]);
    expect(g.sample(null, 10)).toBe(0);
    g.sample(GOVERNOR.reduceAfterMs + 1, 2);
    expect(g.isLowered("planarReflections")).toBe(true);
    expect(g.sample(null, 100)).toBe(1);
    expect(g.sample(Number.NaN, 100)).toBe(1);
    expect(g.sample(-1, 100)).toBe(1);
    expect(g.sample(0, 100)).toBe(1);
  });

  it("resets its hysteresis state", () => {
    const g = new FeatureGovernor(["planarReflections"]);
    g.sample(GOVERNOR.reduceAfterMs + 1, 2);
    expect(g.mask).toBe(1);
    g.reset();
    expect(g.mask).toBe(0);
    expect(g.sample(GOVERNOR.reduceAfterMs + 1, 0.5)).toBe(0);
  });
});

describe("fixed-size diagnostics", () => {
  it("records nothing while disabled and adds nothing per frame", () => {
    const d = new GraphicsDiagnostics();
    d.add("uploadedBytes", 128);
    d.pass("composer", 2);
    d.set("rejectedBatches", 4);
    expect(d.snapshot().uploadedBytes).toBe(0);
    expect(d.snapshot().passes.composer).toEqual({ samples: 0, meanMs: 0, lastMs: 0 });
    d.enabled = true;
    d.add("uploadedBytes", 128);
    d.add("uploadedBytes", 64);
    d.pass("composer", 2);
    d.pass("composer", 4);
    const snap = d.snapshot();
    expect(snap.uploadedBytes).toBe(192);
    expect(snap.passes.composer).toEqual({ samples: 2, meanMs: 3, lastMs: 4 });
    d.reset();
    expect(d.snapshot().uploadedBytes).toBe(0);
    expect(d.passSamples.length).toBeLessThan(10);
    expect(d.counters.length).toBeLessThan(20);
  });

  it("separates resident chunks from rejected and pooled batches", () => {
    const cell = (x: number, n: number): PlantCell => ({ x, z: 0, cols: new Float32Array(n * 3), fraction: 0 });
    const tiles = [{ ix: 0, iz: 0, ready: [cell(0, 4), cell(10, 4), cell(20, 4)] }];
    const base = { camTile: { x: 0, z: 0 }, centre: { x: 0, y: 0 }, tileSize: 200, ringLimit: 2, meadow: false, distant: false, start: 80, end: 95, density: 1, reach: 400, grassReach: 60 };
    const stats: BatchStats = { poolMisses: 0, rejectedBatches: 0 };
    const out: ReturnType<typeof selectPlantBatches<PlantCell>> = [];
    const pool: typeof out = [];
    const batches = selectPlantBatches({ ...base, tiles }, out, pool, stats);
    expect(stats.poolMisses).toBe(3);
    expect(batches).toHaveLength(3);
    packPlantBatches(batches, 6, false, [], undefined, stats);
    expect(stats.rejectedBatches).toBe(2);
  });
});
