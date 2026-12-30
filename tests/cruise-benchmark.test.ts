import { expect, it } from "vitest";
import { BASELINE_ROUTES, BENCH_FEATURES, BENCH_ROUTES, benchReport, benchRoute, benchSettings } from "../lib/cruise/benchmark";
import { FrameTimings } from "../components/cruise/frameTimings";
import { DEFAULTS, PRESETS, graphicsOf, presetOf } from "../components/cruise/settings";
import { sunElevation } from "../components/cruise/atmosphere";
import { WATER_Y } from "../lib/cruise/road";
import { Landscape } from "../lib/cruise/terrain";

it("picks a fixed route by name and ignores anything else", () => {
  expect(benchRoute("?debug&bench=night")).toEqual(BENCH_ROUTES.night);
  expect(benchRoute("?debug&bench=night")).toEqual(benchRoute("?bench=night&debug"));
  expect(benchRoute("?debug&bench=toString")).toBeNull();
  expect(benchRoute("?debug")).toBeNull();
});

it("applies Ultra by default, including the settings that enable MSAA and high shadows", () => {
  const route = benchRoute("?debug&bench=parked")!;
  const settings = benchSettings(route);
  expect(route.preset).toBe("ultra");
  expect(presetOf(settings)).toBe("ultra");
  expect(graphicsOf(settings)).toMatchObject({ scale: 1, motionBlur: true, shake: true, shadows: "high" });
});

it("accepts another graphics preset and falls back to Ultra for an unknown preset", () => {
  const route = benchRoute("?debug&bench=night&preset=medium")!;
  expect(route).toEqual({ ...BENCH_ROUTES.night, preset: "medium" });
  expect(presetOf(benchSettings(route))).toBe("medium");
  expect(benchRoute("?debug&bench=night&preset=toString")).toEqual(BENCH_ROUTES.night);
});

it("summarises a capture and starts a new one on reset", () => {
  const t = new FrameTimings();
  t.enabled = true;
  for (let i = 0, now = 1000; i < 101; i++, now += i === 50 ? 40 : 16) t.tick(now);
  const r = benchReport(t);
  expect(r.frames).toBe(100);
  expect(r.longShare).toBeCloseTo(0.01);
  expect(r.p50).toBeCloseTo(16);
  t.reset();
  expect(benchReport(t).frames).toBe(0);
});

it("reports missing GPU timing apart from an empty capture and a real reading", () => {
  const t = new FrameTimings();
  expect(benchReport(t, null).gpu).toBeNull();
  const empty = { count: 0, disjoint: 0, mean: () => null, percentile: () => null };
  expect(benchReport(t, empty).gpu).toEqual({ samples: 0, disjoint: 0, mean: null, p50: null, p95: null });
  const zero = { count: 3, disjoint: 1, mean: () => 0, percentile: () => 0 };
  expect(benchReport(t, zero).gpu).toEqual({ samples: 3, disjoint: 1, mean: 0, p50: 0, p95: 0 });
});

it("reports how the drawn resolution was spread, and forgets it on reset", () => {
  const t = new FrameTimings();
  t.drawnAt(0.5);
  expect(benchReport(t).scales).toEqual({});
  t.enabled = true;
  for (const s of [1, 1, 1, 0.9]) t.drawnAt(s);
  expect(benchReport(t).scales).toEqual({ "0.90": 0.25, "1.00": 0.75 });
  t.reset();
  expect(benchReport(t).scales).toEqual({});
});

const ORIGINAL = ["parked", "forest", "highway", "night", "wet", "dawn", "winter"];

it("leaves the original seven routes as they were, so older captures stay comparable", () => {
  expect(ORIGINAL.map((name) => BENCH_ROUTES[name])).toEqual([
    [12, "clear", "summer", 0], [12, "clear", "summer", 100], [12, "clear", "summer", 300], [23, "clear", "summer", 140],
    [22, "rain", "summer", 120], [5.5, "clear", "summer", 120], [12, "clear", "winter", 100],
  ].map(([hour, weather, season, kmh]) => ({ seed: 4242, hour, weather, season, camera: "chase", preset: "ultra", kmh })));
});

it("starts the added routes at their surveyed places on the same road", () => {
  expect(BENCH_ROUTES.fog).toMatchObject({ seed: 4242, weather: "fog", startS: 2000 });
  expect(BENCH_ROUTES.water).toMatchObject({ seed: 4242, weather: "clear", startS: 3460 });
  expect(BENCH_ROUTES.wetbend).toMatchObject({ seed: 4242, weather: "rain", startS: 4960 });
  expect(BENCH_ROUTES.sunset).toMatchObject({ seed: 4242, weather: "clear", hour: 19, startS: 2000 });
});

it("really has open water ahead, a sharp bend, and a low sun at those places", () => {
  const land = new Landscape(4242);
  const at = (s: number) => land.road.at(s, { x: 0, y: 0, z: 0, heading: 0, curvature: 0, grade: 0 });
  const water = at(BENCH_ROUTES.water.startS!);
  for (const d of [15, 40, 80]) {
    const x = water.x + Math.cos(water.heading) * d, z = water.z + Math.sin(water.heading) * d;
    expect(land.hills(x, z) + land.supportHeight(x, z)).toBeLessThan(WATER_Y - 0.5);
  }
  const bend = BENCH_ROUTES.wetbend.startS!;
  expect(Math.max(...Array.from({ length: 15 }, (_, i) => Math.abs(at(bend + 20 + i * 10).curvature)))).toBeGreaterThan(0.008);
  const elevation = sunElevation(BENCH_ROUTES.sunset.hour, "summer");
  expect(elevation).toBeGreaterThan(0);
  expect(elevation).toBeLessThan(10);
});

it("fixes the resolution and switches single effects off for paired runs", () => {
  const fixed = benchSettings(benchRoute("?debug&bench=highway&preset=medium&scale=100")!);
  expect(fixed.scale).toBe("100");
  expect(graphicsOf(fixed).scale).toBe(1);
  const paired = benchSettings(benchRoute("?debug&bench=water&off=planarReflections,bloom,volumetrics")!);
  expect(paired).toMatchObject({ planarReflections: "off", bloom: false, volumetrics: "off", colorGrade: "auto", shadows: "high", clouds: true });
  expect(benchSettings(benchRoute("?bench=night&off=shadows,clouds,shake,colorGrade,surfaceDetail")!))
    .toMatchObject({ shadows: "off", clouds: false, shake: false, colorGrade: "off", surfaceDetail: "off" });
  expect(benchRoute("?bench=night&scale=900&off=toString,vegetation")).toEqual(BENCH_ROUTES.night);
});

it("gives every route a complete set of settings on every preset", () => {
  for (const name of Object.keys(BENCH_ROUTES)) for (const { id } of PRESETS) {
    const settings = benchSettings(benchRoute(`?bench=${name}&preset=${id}`)!);
    expect(presetOf(settings)).toBe(id);
    expect(Object.keys(settings).sort()).toEqual(Object.keys(DEFAULTS).sort());
  }
});

it("switches single effects back on for paired comparisons", () => {
  expect(BENCH_FEATURES).toEqual(["bloom", "clouds", "shadows", "shake", "surfaceDetail", "planarReflections", "volumetrics", "colorGrade", "motionBlur"]);
  const route = benchRoute("?debug&bench=highway&preset=low&on=bloom,clouds,shadows,planarReflections,volumetrics,colorGrade,surfaceDetail,shake")!;
  expect(route.on).toEqual(["bloom", "clouds", "shadows", "planarReflections", "volumetrics", "colorGrade", "surfaceDetail", "shake"]);
  expect(benchSettings(route)).toMatchObject({
    bloom: true, clouds: true, shadows: "on", shake: true,
    surfaceDetail: "auto", planarReflections: "auto", volumetrics: "auto", colorGrade: "auto",
  });
  expect(benchSettings(benchRoute("?bench=highway&preset=ultra&on=shadows")!).shadows).toBe("high");
  expect(benchSettings(benchRoute("?bench=highway&preset=medium&off=planarReflections")!)).toMatchObject({ planarReflections: "off" });
  expect(benchRoute("?bench=night&on=toString,vegetation")).toEqual(BENCH_ROUTES.night);
});

it("lists the routes of the shared graphics baseline", () => {
  expect([...BASELINE_ROUTES]).toEqual(["parked", "forest", "highway", "night", "dawn", "wetbend", "water", "fog", "winter"]);
  for (const route of BASELINE_ROUTES) expect(BENCH_ROUTES[route]).toBeDefined();
});

it("keeps heavy effects away from Low and Medium on every route", () => {
  for (const name of Object.keys(BENCH_ROUTES)) for (const id of ["low", "medium"]) {
    const graphics = graphicsOf(benchSettings(benchRoute(`?bench=${name}&preset=${id}`)!));
    expect(graphics).toMatchObject({ planarReflections: false, volumetrics: "off" });
  }
});

it("keeps a whole 60-second run, not only its last few seconds", () => {
  const t = new FrameTimings();
  t.enabled = true;
  for (let i = 0, now = 1000; i <= 3600; i++, now += i <= 600 ? 40 : 16) t.tick(now);
  for (let i = 0; i < 3600; i++) t.drawnAt(1);
  expect(benchReport(t).frames).toBe(3600);
  expect(benchReport(t).longShare).toBeCloseTo(600 / 3600);
});
