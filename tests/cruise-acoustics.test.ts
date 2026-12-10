import { describe, expect, it } from "vitest";
import { enclosureReverb, passByGain, windCutoff, windGain } from "../lib/audio/spatial";
import { AcousticChunk, type AcousticSample } from "../lib/cruise/acoustics";

const empty = () => new Float32Array();
const sample = (): AcousticSample => ({ overhead: Infinity, wall: Infinity, passing: Infinity });

describe("spatial sound mappings", () => {
  it("builds wind from barely audible at 50 to clear at 200 and caps extreme speeds", () => {
    expect(windGain(0)).toBe(0);
    expect(windGain(50)).toBeLessThan(0.01);
    expect(windGain(200)).toBeGreaterThan(0.2);
    expect(windGain(200)).toBe(windGain(-200));
    expect(windGain(1000)).toBe(windGain(260));
    for (let speed = 0; speed < 300; speed += 5) {
      expect(windGain(speed + 5)).toBeGreaterThanOrEqual(windGain(speed));
      expect(windCutoff(speed + 5)).toBeGreaterThanOrEqual(windCutoff(speed));
    }
  });

  it("shelters Bonnet, modulates slow gusts and mixes weather without exceeding bounds", () => {
    expect(windGain(200, true)).toBeLessThan(windGain(200) * 0.5);
    expect(windGain(200, false, 1)).toBeGreaterThan(windGain(200));
    expect(windGain(0, false, 0, 1)).toBeGreaterThan(0);
    expect(windCutoff(200, 1)).toBeLessThan(windCutoff(200));
    expect(windGain(200, false, 0, 0, 0)).not.toBe(windGain(200, false, 0, 0, 10));
    expect(Math.abs(windGain(200, false, 0, 0, 1) - windGain(200, false, 0, 0, 1.016))).toBeLessThan(0.001);
  });

  it("keeps open country dry and increases bounded reflections near a roof or wall", () => {
    expect(enclosureReverb(Infinity, Infinity)).toBe(0);
    expect(enclosureReverb(20, 30)).toBe(0);
    expect(enclosureReverb(4, Infinity)).toBeGreaterThan(enclosureReverb(10, Infinity));
    expect(enclosureReverb(Infinity, 3)).toBeGreaterThan(enclosureReverb(Infinity, 20));
    expect(enclosureReverb(2, 1)).toBeLessThanOrEqual(0.75);
    expect(enclosureReverb(-2, Infinity)).toBe(0);
    expect(enclosureReverb(NaN, NaN)).toBe(0);
  });

  it("limits pass-bys to nearby objects at speed and peaks at closest approach", () => {
    expect(passByGain(50, 0)).toBe(0);
    expect(passByGain(200, 7)).toBe(0);
    expect(passByGain(200, Infinity)).toBe(0);
    expect(passByGain(200, 1)).toBeGreaterThan(passByGain(200, 4));
    expect(passByGain(200, 1)).toBe(passByGain(-200, 1));
    expect(passByGain(1000, 0)).toBeLessThanOrEqual(0.095);
  });
});

describe("built scenery acoustics", () => {
  it("reflects beneath a bridge deck, stays dry on top and outside its footprint", () => {
    const chunk = new AcousticChunk(new Float32Array([-5, 8, -5, 5, 8, -5, 0, 8, 5]), empty(), empty());
    const under = sample();
    chunk.sample(0, 2, 0, under);
    expect(under.overhead).toBe(6);
    const above = sample();
    chunk.sample(0, 9, 0, above);
    expect(enclosureReverb(above.overhead, above.wall)).toBe(0);
    const outside = sample();
    chunk.sample(8, 2, 0, outside);
    expect(outside.overhead).toBe(Infinity);
  });

  it("uses actual wall distance and the vertical extent of piers and poles", () => {
    const chunk = new AcousticChunk(empty(), new Float32Array([4, 0, -5, 4, 8, -5, 4, 0, 5]), new Float32Array([2, 0, 0, 6]));
    const near = sample();
    chunk.sample(0, 1, 0, near);
    expect(near.wall).toBeCloseTo(4);
    expect(near.passing).toBe(2);
    const above = sample();
    chunk.sample(2, 10, 0, above);
    expect(above.passing).toBe(4);
    const far = sample();
    chunk.sample(100, 0, 0, far);
    expect(far).toEqual(sample());
  });

  it("combines chunks in the same output without allocating query results", () => {
    const first = new AcousticChunk(empty(), empty(), new Float32Array([2, 0, 0, 6]));
    const second = new AcousticChunk(empty(), empty(), new Float32Array([5, 0, 0, 6]));
    const out = sample();
    first.sample(0, 1, 0, out);
    second.sample(0, 1, 0, out);
    expect(out.passing).toBe(2);
  });
});
