import { describe, expect, it } from "vitest";
import { ResolutionGovernor } from "../lib/cruise/resolution";

const run = (g: ResolutionGovernor, frames: number, ms: number, target = 1000 / 60) => {
  for (let i = 0; i < frames; i++) g.sample(ms, target);
  return g.scale;
};

describe("cruise resolution", () => {
  it("holds native resolution at the target, including a capped 30 Hz screen", () => {
    expect(run(new ResolutionGovernor(), 600, 1000 / 60)).toBe(1);
    expect(run(new ResolutionGovernor(), 300, 1000 / 30, 1000 / 30)).toBe(1);
  });

  it("ignores a brief hitch but drops for sustained missed frames", () => {
    const g = new ResolutionGovernor();
    run(g, 60, 1000 / 60);
    g.sample(80, 1000 / 60);
    expect(g.scale).toBe(1);
    expect(run(g, 60, 33)).toBeLessThan(1);
    expect(run(g, 600, 33)).toBe(0.6);
  });

  it("recovers slowly, with a dead band and a ceiling", () => {
    const g = new ResolutionGovernor();
    run(g, 180, 33);
    const low = g.scale;
    expect(run(g, 240, 17)).toBe(low);
    expect(run(g, 180, 1000 / 60)).toBeGreaterThan(low);
    expect(run(g, 20000, 1000 / 60)).toBe(1);
  });

  it("honours fixed resolution and resets when the ceiling or toggle changes", () => {
    const g = new ResolutionGovernor();
    g.configure(0.75, false);
    expect(run(g, 600, 40)).toBe(0.75);
    g.configure(0.75, true);
    expect(run(g, 600, 40)).toBe(0.6);
    g.configure(0.5, true);
    expect(run(g, 600, 40)).toBe(0.5);
    g.configure(1.5, false);
    expect(run(g, 600, 40)).toBe(1.5);
  });

  it("still reduces resolution when visible frames take more than a second", () => {
    const g = new ResolutionGovernor();
    expect(run(g, 10, 1200)).toBe(0.6);
  });

  it("ignores hidden-tab gaps and invalid samples", () => {
    const g = new ResolutionGovernor();
    for (const ms of [0, -1, NaN, Infinity, 30000]) expect(g.sample(ms, 16)).toBe(1);
    expect(g.sample(33, NaN)).toBe(1);
    expect(g.sample(33, 0)).toBe(1);
  });
});
