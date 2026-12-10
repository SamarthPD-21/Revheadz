import { describe, expect, it } from "vitest";
import { forecast, roadPuddle, weatherAt, wetGrip } from "../lib/cruise/forecast";
import { DEFAULTS } from "../components/cruise/settings";

const channels = ["cloud", "rain", "haze", "wet"] as const;

describe("changing cruise weather", () => {
  it("defaults new drives to changing weather", () => {
    expect(DEFAULTS.weather).toBe("changing");
  });

  it("replays the same seed and time, with different forecasts on other roads", () => {
    const samples = (seed: number) => Array.from({ length: 40 }, (_, i) => forecast(seed, i * 45));
    expect(samples(42)).toEqual(samples(42));
    expect(samples(42)).not.toEqual(samples(43));
    expect(weatherAt("changing", 42, 500)).toEqual(forecast(42, 500));
  });

  it("stays bounded and smooth each second, including cycle boundaries", () => {
    for (const seed of [1, 42, 998, -34]) {
      let previous = forecast(seed, 0);
      const seen = new Set<string>();
      for (let t = 1; t <= 4000; t++) {
        const current = forecast(seed, t);
        seen.add(current.label);
        for (const channel of channels) {
          expect(current[channel]).toBeGreaterThanOrEqual(0);
          expect(current[channel]).toBeLessThanOrEqual(1);
          expect(Math.abs(current[channel] - previous[channel])).toBeLessThan(0.02);
        }
        previous = current;
      }
      expect(seen.has("clear")).toBe(true);
      expect(seen.has("clouding over")).toBe(true);
      expect(seen.has("light rain")).toBe(true);
      expect(seen.has("clearing")).toBe(true);
    }
  }, 60_000);

  it("has both light and heavy rain forecasts", () => {
    const labels = new Set(Array.from({ length: 20 }, (_, seed) => forecast(seed, 600).label));
    expect(labels.has("heavy rain")).toBe(true);
    expect(labels.has("light rain")).toBe(true);
  });

  it("soaks after rain starts and takes minutes to dry after it stops", () => {
    for (const seed of [1, 42, 998]) {
      let previous = forecast(seed, 0);
      let onset = false;
      let stopped = -1;
      let peakRain = 0;
      let wetAtPeak = 0;
      let maxWet = 0;
      for (let t = 1; t < 2000; t++) {
        const current = forecast(seed, t);
        if (!onset && current.rain > 0.01) {
          expect(current.wet).toBeLessThan(0.02);
          onset = true;
        }
        if (current.rain > peakRain) {
          peakRain = current.rain;
          wetAtPeak = current.wet;
        }
        maxWet = Math.max(maxWet, current.wet);
        if (current.rain > 0 && previous.rain > 0) expect(current.wet).toBeGreaterThanOrEqual(previous.wet);
        if (previous.rain > 0 && current.rain === 0) {
          stopped = t;
          expect(current.wet).toBeGreaterThan(0.7);
          expect(forecast(seed, t + 120).wet).toBeGreaterThan(0.45);
          expect(forecast(seed, t + 600).wet).toBe(0);
          break;
        }
        previous = current;
      }
      expect(onset).toBe(true);
      expect(stopped).toBeGreaterThan(0);
      expect(maxWet).toBeGreaterThan(wetAtPeak);
    }
  });

  it("keeps each fixed choice independent of time and seed", () => {
    const expected = {
      clear: { cloud: 0, rain: 0, haze: 0, wet: 0, label: "clear" },
      haze: { cloud: 0.35, rain: 0, haze: 0.083, wet: 0, label: "haze" },
      fog: { cloud: 0.7, rain: 0, haze: 1, wet: 0, label: "fog" },
      rain: { cloud: 1, rain: 1, haze: 0.442, wet: 1, label: "rain" },
    } as const;
    for (const choice of ["clear", "haze", "fog", "rain"] as const) {
      expect(weatherAt(choice, 1, 0)).toEqual(expected[choice]);
      expect(weatherAt(choice, 982, 1800)).toEqual(expected[choice]);
    }
  });
});

describe("wet grip factor", () => {
  it("forms standing water only after the road soaks", () => {
    let deepest = 0;
    for (let x = 0; x < 60; x += 2) {
      for (let z = 0; z < 60; z += 2) {
        expect(roadPuddle(0, x, z)).toBe(0);
        expect(roadPuddle(0.3, x, z)).toBe(0);
        const pool = roadPuddle(1, x, z);
        deepest = Math.max(deepest, pool);
        expect(pool).toBeGreaterThanOrEqual(0);
        expect(pool).toBeLessThanOrEqual(1);
        expect(wetGrip(1, false, pool)).toBeLessThanOrEqual(wetGrip(1, false));
      }
    }
    expect(deepest).toBe(1);
  });

  it("preserves dry grip and progressively reduces wet road and loose grip", () => {
    for (const loose of [false, true]) {
      expect(wetGrip(0, loose)).toBe(1);
      expect(wetGrip(0.5, loose)).toBeLessThan(1);
      expect(wetGrip(1, loose)).toBeLessThan(wetGrip(0.5, loose));
      expect(wetGrip(1, loose, 0.5)).toBeLessThan(wetGrip(1, loose));
    }
    expect(wetGrip(1, false)).toBeCloseTo(0.84);
    expect(wetGrip(1, true)).toBeLessThan(wetGrip(1, false));
  });
});
