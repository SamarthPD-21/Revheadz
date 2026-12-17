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
