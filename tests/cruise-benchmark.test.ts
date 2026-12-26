import { expect, it } from "vitest";
import { BENCH_ROUTES, benchReport, benchRoute, benchSettings } from "../lib/cruise/benchmark";
import { FrameTimings } from "../components/cruise/frameTimings";
import { graphicsOf, presetOf } from "../components/cruise/settings";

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
