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

  it("keeps native resolution through load hitches while the GPU has headroom", () => {
    const g = new ResolutionGovernor();
    const t = 1000 / 60;
    for (let i = 0; i < 60; i++) g.sample(t, t, 7);
    // a burst of CPU-side stalls (tile builds, shader compiles) with short GPU frames
    for (let i = 0; i < 20; i++) g.sample(150, t, 8);
    // a one-off PMREM/compile spike on the GPU
    g.sample(90, t, 80);
    for (let i = 0; i < 600; i++) g.sample(t, t, 7.5);
    expect(g.scale).toBe(1);
  });

  it("returns to full resolution within seconds once the GPU is under budget", () => {
    const g = new ResolutionGovernor();
    const t = 1000 / 60;
    run(g, 60, 150); // dropped before any GPU timing arrived
    expect(g.scale).toBeLessThan(1);
    // 7 ms at native, cheaper while fewer pixels are drawn
    for (let i = 0; i < 240; i++) g.sample(t, t, 7 * g.scale ** 2);
    expect(g.scale).toBe(1);
    for (let i = 0; i < 600; i++) g.sample(t, t, 7);
    expect(g.scale).toBe(1);
  });

  it("still lowers resolution under sustained GPU overload and stays down", () => {
    const g = new ResolutionGovernor();
    const t = 1000 / 60;
    for (let i = 0; i < 180; i++) g.sample(25, t, 22);
    const low = g.scale;
    expect(low).toBeLessThan(1);
    // GPU cost that would not fit at full resolution does not bounce back
    for (let i = 0; i < 600; i++) g.sample(t, t, 13 * (g.scale / low) ** 2);
    expect(g.scale).toBeLessThan(1);
  });

  it("ignores hidden-tab gaps and invalid samples", () => {
    const g = new ResolutionGovernor();
    for (const ms of [0, -1, NaN, Infinity, 30000]) expect(g.sample(ms, 16)).toBe(1);
    expect(g.sample(33, NaN)).toBe(1);
    expect(g.sample(33, 0)).toBe(1);
  });
});
