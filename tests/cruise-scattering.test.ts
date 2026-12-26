import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import { Atmosphere, sunElevation } from "../components/cruise/atmosphere";
import { FIXED_WEATHER } from "../lib/cruise/forecast";
import { beamTransmission } from "../lib/cruise/headlights";
import {
  SCATTER_FOOTPRINT,
  SCATTER_SAMPLES,
  airScatter,
  beamBounds,
  coneSegment,
  depthAccept,
  flareFade,
  linearDepth,
  sunScreenFade,
  sunShaftStrength,
  transmittance,
} from "../lib/cruise/scattering";

vi.mock("three", async (original) => {
  const three = await original<typeof import("three")>();
  return {
    ...three,
    PMREMGenerator: class {
      fromScene() { return { texture: new three.Texture(), dispose() {} }; }
      dispose() {}
    },
  };
});

describe("depth reconstruction", () => {
  it.each([[0.1, 9000], [0.025, 9000]])("returns the camera's limits for near %s", (near, far) => {
    expect(linearDepth(0, near, far)).toBeCloseTo(near, 8);
    expect(linearDepth(1, near, far)).toBeCloseTo(far, 4);
  });

  it("inverts the perspective depth of a point in between", () => {
    const near = 0.1, far = 9000, z = 42;
    const depth = (far / (far - near)) * (1 - near / z);
    expect(linearDepth(depth, near, far)).toBeCloseTo(z, 6);
  });
});

describe("headlight cone", () => {
  const low = beamBounds("low");
  const out = [0, 0];
  const segment = (o: number[], d: number[], maxT = 1000, bounds = low) =>
    coneSegment(o[0], o[1], o[2], d[0], d[1], d[2], bounds, maxT, out) ? [...out] : null;

  it("clips a ray crossing the beam to the part inside it", () => {
    const hit = segment([-20, -1, 20], [1, 0, 0])!;
    expect(hit[0]).toBeCloseTo(20 - Math.sqrt((low.slope * 20) ** 2 - 1), 5);
    expect(hit[1]).toBeCloseTo(20 + Math.sqrt((low.slope * 20) ** 2 - 1), 5);
  });

  it("stops at the scene and at the beam's reach", () => {
    const along = [0, -0.1, 1].map((v) => v / Math.hypot(0.1, 1));
    expect(segment([0, 0, -8], along, 30)![1]).toBeCloseTo(30, 6);
    const far = segment([0, 0, -8], along)!;
    expect(-8 + far[1] * along[2]).toBeLessThanOrEqual(low.reach + 1e-6);
    expect(-8 + far[0] * along[2]).toBeGreaterThan(0);
  });

  it("finds nothing behind the lamp, beside the beam or beyond the scene", () => {
    expect(segment([0, -1, -5], [0, 0, -1])).toBeNull();
    expect(segment([30, -1, 0], [0, 0, 1], 40)).toBeNull();
    expect(segment([0, -1, -8], [0, 0, 1], 5)).toBeNull();
  });

  it("stays on the forward half of a ray running nearly along the axis", () => {
    const hit = segment([0.1, -0.5, -10], [0, 0, 1])!;
    expect(hit[0]).toBeGreaterThan(10);
  });

  it.each(["low", "high"] as const)("bounds everything the %s beam lights", (beam) => {
    const bounds = beamBounds(beam);
    for (let right = -0.77; right <= 0.77; right += 0.01) {
      for (let up = -0.77; up <= 0.77; up += 0.002) {
        if (beamTransmission(beam, right, up) <= 1e-4) continue;
        expect(up).toBeLessThanOrEqual(bounds.top);
        expect(up).toBeGreaterThanOrEqual(bounds.bottom);
        expect(Math.hypot(right, up)).toBeLessThanOrEqual(bounds.slope);
      }
    }
  });

  it("keeps the low beam's cutoff level and lets the high beam rise above it", () => {
    expect(beamBounds("low").top).toBeLessThan(0.03);
    expect(beamBounds("high").top).toBeGreaterThan(0.15);
    expect(segment([-20, 2, 20], [1, 0, 0])).toBeNull();
    expect(segment([-20, 2, 20], [1, 0, 0], 1000, beamBounds("high"))).not.toBeNull();
  });
});

describe("air", () => {
  it("lets less through the farther and the thicker it is", () => {
    let last = 1;
    for (let d = 0; d <= 400; d += 10) {
      const t = transmittance(d, 0.0045);
      expect(t).toBeLessThanOrEqual(last);
      expect(t).toBeGreaterThanOrEqual(0);
      last = t;
    }
    expect(transmittance(50, 0.0045)).toBeLessThan(transmittance(50, 0.0022));
    expect(transmittance(500, 0)).toBe(1);
  });

  it("scatters headlights only in fog, rain or snow", () => {
    expect(airScatter(FIXED_WEATHER.clear)).toBe(0);
    expect(airScatter(FIXED_WEATHER.haze)).toBe(0);
    expect(airScatter(FIXED_WEATHER.fog)).toBeGreaterThan(airScatter(FIXED_WEATHER.rain));
    expect(airScatter(FIXED_WEATHER.rain)).toBeGreaterThan(0.3);
    expect(airScatter({ ...FIXED_WEATHER.clear, snow: 1 })).toBeGreaterThan(0.3);
  });
});

describe("sun shafts", () => {
  it("shows them for a low sun under broken cloud only", () => {
    expect(sunShaftStrength(6, 0.1, 0)).toBeGreaterThan(0.1);
    expect(sunShaftStrength(-1, 0, 0)).toBe(0);
    expect(sunShaftStrength(45, 0, 0)).toBe(0);
    expect(sunShaftStrength(6, 0.9, 0)).toBe(0);
  });

  it("eases off while the lens flare is lighting the sun", () => {
    expect(sunShaftStrength(6, 0.1, 1)).toBeLessThan(sunShaftStrength(6, 0.1, 0));
  });

  it("never jumps as the flare fades with gathering cloud or comes up with the sun", () => {
    const atmosphere = new Atmosphere({ toneMappingExposure: 1 } as THREE.WebGLRenderer);
    Object.assign(atmosphere, { flare: new THREE.Group() });
    const scene = new THREE.Scene();
    const strength = (hour: number, cloud: number) => {
      atmosphere.set(hour, "changing", scene, "summer", { ...FIXED_WEATHER.clear, cloud });
      return atmosphere.shafts.strength;
    };
    const largestStep = (values: number[]) => Math.max(...values.slice(1).map((v, i) => Math.abs(v - values[i])));
    const evening = Array.from({ length: 2401 }, (_, i) => 12 + i * 0.005).find((h) => sunElevation(h, "summer") < 6)!;
    const byCloud = Array.from({ length: 1001 }, (_, i) => strength(evening, i / 1000));
    const byHour = Array.from({ length: 2401 }, (_, i) => strength(12 + i * 0.005, 0.1));
    expect(Math.max(...byCloud)).toBeGreaterThan(0.1);
    expect(Math.max(...byHour)).toBeGreaterThan(0.1);
    expect(largestStep(byCloud)).toBeLessThan(0.005);
    expect(largestStep(byHour)).toBeLessThan(0.01);
  }, 60_000);

  it("rejects a sun behind the camera and fades it past the screen's edge", () => {
    expect(sunScreenFade(-0.5, 0.5, 0.5)).toBe(0);
    expect(sunScreenFade(0, 0.5, 0.5)).toBe(0);
    expect(sunScreenFade(0.9, 0.5, 0.5)).toBe(1);
    const near = sunScreenFade(0.9, 1.1, 0.5);
    expect(near).toBeGreaterThan(0);
    expect(near).toBeLessThan(1);
    expect(sunScreenFade(0.9, 1.4, 0.5)).toBe(0);
    expect(sunScreenFade(0.9, 0.5, -0.4)).toBe(0);
  });
});

describe("quality", () => {
  it("takes six and four samples on High, ten and six on Ultra, none when off", () => {
    expect(SCATTER_SAMPLES.off).toEqual({ sun: 0, cone: 0 });
    expect(SCATTER_SAMPLES.quarter).toEqual({ sun: 6, cone: 4 });
    expect(SCATTER_SAMPLES["quarter-enhanced"]).toEqual({ sun: 10, cone: 6 });
  });
});

describe("silhouettes", () => {
  it.each([800, 801, 802, 803, 1366])("reads every one of %i pixels into the quarter texel that covers it", (width) => {
    const quarter = Math.ceil(width / 4);
    for (let pixel = 0; pixel < width; pixel++) {
      const texel = Math.floor(((pixel + 0.5) / width) * quarter);
      const centre = ((texel + 0.5) / quarter) * width;
      expect(SCATTER_FOOTPRINT.map((offset) => Math.floor(centre + offset))).toContain(pixel);
    }
  });

  it("takes no light from a texel lying well behind the pixel", () => {
    expect(depthAccept(8, 8)).toBe(1);
    expect(depthAccept(8, 3)).toBe(1);
    expect(depthAccept(8, 8.2)).toBe(1);
    expect(depthAccept(8, 30)).toBe(0);
    expect(depthAccept(8, 9000)).toBe(0);
    expect(depthAccept(20, 24)).toBeGreaterThan(0);
    expect(depthAccept(20, 24)).toBeLessThan(1);
  });
});

describe("flare at the screen's edge", () => {
  it("fades out past the edge instead of vanishing on it", () => {
    expect(flareFade(0, 0)).toBe(1);
    expect(flareFade(1, -1)).toBe(1);
    expect(flareFade(1.001, 0)).toBeGreaterThan(0.99);
    expect(flareFade(0, -1.15)).toBeGreaterThan(0);
    expect(flareFade(0, -1.15)).toBeLessThan(1);
    expect(flareFade(1.4, 0)).toBe(0);
    expect(flareFade(0, 40)).toBe(0);
  });
});
