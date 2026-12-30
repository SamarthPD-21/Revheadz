import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { SurfaceDetail } from "../components/cruise/surfaceTextures";
import { highwayAt } from "../lib/cruise/road";
import { DETAIL_KINDS, HEIGHT_RANGE, buildDetail, buildGround, unpackNormal, type DetailKind } from "../lib/cruise/surfaceNoise";
import {
  COBBLE_BLOCK, MAX_RELIEF_STEPS, RELIEF_TIERS, cobbleAt, reliefMarch, reliefSteps, reliefWeight,
} from "../lib/cruise/surfaceRelief";

function drain<T>(work: Generator<void, T>): T {
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}

const SIZE = 128;
const TILE: Record<DetailKind, [number, number]> = { road: [10.5, 12], concrete: [0.6, 0.6], metal: [0.8, 0.8], timber: [1.2, 1.2], cobble: [1.2, 1.2] };

/** Summed step in a channel across the wrap and between two middle texels. */
function seams(data: Uint8Array, channel: number, wrapU: boolean): { seam: number; inside: number } {
  const at = (x: number, y: number) => data[(y * SIZE + x) * 4 + channel];
  let seam = 0, inside = 0;
  for (let i = 0; i < SIZE; i++) {
    seam += Math.abs(at(i, 0) - at(i, SIZE - 1)) + (wrapU ? Math.abs(at(0, i) - at(SIZE - 1, i)) : 0);
    inside += Math.abs(at(i, 64) - at(i, 63)) + (wrapU ? Math.abs(at(64, i) - at(63, i)) : 0);
  }
  return { seam, inside };
}

describe("packed heights", () => {
  it("are continuous across the period and use their range", () => {
    for (const kind of DETAIL_KINDS) {
      const data = drain(buildDetail(kind, SIZE, SIZE));
      const { seam, inside } = seams(data, 3, kind !== "road");
      expect(seam, kind).toBeLessThan(inside * 2.5 + SIZE);
      let low = 255, high = 0;
      for (let k = 3; k < data.length; k += 4) {
        low = Math.min(low, data[k]);
        high = Math.max(high, data[k]);
      }
      expect(high - low, kind).toBeGreaterThan(80);
    }
  }, 60_000);

  it("agree with the stored normals' slopes", () => {
    for (const kind of DETAIL_KINDS) {
      const data = drain(buildDetail(kind, SIZE, SIZE));
      const [low, high] = HEIGHT_RANGE[kind];
      const metres = (x: number, y: number) => low + (data[(y * SIZE + x) * 4 + 3] / 255) * (high - low);
      const normal: [number, number, number] = [0, 0, 0];
      let error = 0, size = 0;
      for (let y = 1; y < SIZE - 1; y++) {
        for (let x = 1; x < SIZE - 1; x++) {
          // texels clamped to the ends of the range carry no slope
          const around = [data[(y * SIZE + x - 1) * 4 + 3], data[(y * SIZE + x + 1) * 4 + 3]];
          if (around.some((a) => a === 0 || a === 255)) continue;
          const k = (y * SIZE + x) * 4;
          unpackNormal(data[k], data[k + 1], normal);
          const slope = (metres(x + 1, y) - metres(x - 1, y)) / ((2 * TILE[kind][0]) / SIZE);
          if (Math.abs(slope) > 0.9) continue;
          error += Math.abs(slope + normal[0] / Math.max(0.1, normal[2]));
          size += Math.abs(slope);
        }
      }
      expect(error, kind).toBeLessThan(size * 0.4);
    }
  }, 60_000);

  it("gives the ground tile a full, seamless height field", () => {
    const data = drain(buildGround(SIZE));
    const { seam, inside } = seams(data, 3, true);
    expect(seam).toBeLessThan(inside * 1.5);
    const heights = Array.from({ length: SIZE * SIZE }, (_, i) => data[i * 4 + 3]);
    expect(Math.min(...heights)).toBe(0);
    expect(Math.max(...heights)).toBe(255);
  }, 60_000);
});

describe("parallax limits and fading", () => {
  it("keeps the step counts inside each tier", () => {
    for (const facing of [-1, 0, 0.3, 0.7, 1, 2]) {
      expect(reliefSteps("low", facing)).toBe(0);
      expect(reliefSteps("medium", facing)).toBe(0);
      for (const tier of ["high", "ultra"] as const) {
        const steps = reliefSteps(tier, facing);
        expect(steps).toBeGreaterThanOrEqual(RELIEF_TIERS[tier].min);
        expect(steps).toBeLessThanOrEqual(RELIEF_TIERS[tier].max);
        expect(RELIEF_TIERS[tier].max).toBeLessThanOrEqual(MAX_RELIEF_STEPS);
      }
    }
    expect(reliefSteps("ultra", 0)).toBeGreaterThan(reliefSteps("ultra", 1));
  });

  it("fades smoothly with distance and angle, and under snow, water and paint", () => {
    expect(reliefWeight(0, 12, 1)).toBe(1);
    expect(reliefWeight(12, 12, 1)).toBe(0);
    expect(reliefWeight(0, 0, 1)).toBe(0);
    expect(reliefWeight(0, 12, 0.05)).toBe(0);
    let last = 1;
    for (let d = 0; d <= 20; d += 0.25) {
      const w = reliefWeight(d, 20, 1);
      expect(w).toBeLessThanOrEqual(last);
      expect(last - w).toBeLessThan(0.05);
      last = w;
    }
    expect(reliefWeight(0, 12, 1, 1)).toBeLessThan(0.2);
    expect(reliefWeight(0, 12, 1, 0, 1)).toBeLessThan(0.2);
    expect(reliefWeight(0, 12, 1, 0, 0, 1)).toBe(0);
  });

  it("finds where the ray meets the surface and leaves a flat map alone", () => {
    expect(reliefMarch(() => 1, 6)).toBe(0);
    expect(reliefMarch(() => 0.5, 6)).toBeCloseTo(0.5, 5);
    expect(reliefMarch(() => 0, 6)).toBeCloseTo(1, 5);
    expect(reliefMarch((t) => (t < 0.55 ? 0 : 1), 10)).toBeLessThanOrEqual(0.6);
    expect(reliefMarch(() => 0.5, 0)).toBe(0);
  });
});

describe("cobbled strips", () => {
  it("are placed the same every time, on a share of the road, easing in and out", () => {
    let paved = 0, previous = cobbleAt(0);
    for (let s = 0; s < 36_000; s += 2) {
      const at = cobbleAt(s);
      expect(at).toBe(cobbleAt(s));
      expect(Math.abs(at - previous)).toBeLessThan(0.6);
      if (highwayAt(s) === 1) expect(at).toBe(0);
      if (at > 0) paved++;
      previous = at;
    }
    expect(paved).toBeGreaterThan(1000);
    expect(paved).toBeLessThan(9000);
    for (let block = 0; block < 50; block++) expect(cobbleAt(block * COBBLE_BLOCK)).toBe(0);
  });
});

describe("road relief shader", () => {
  const compile = (surface: SurfaceDetail) => {
    const material = new THREE.MeshStandardMaterial();
    surface.apply(material, "road", { markings: new THREE.Texture() });
    const shader = {
      uniforms: {} as Record<string, { value: unknown }>,
      vertexShader: "#include <common>\n#include <begin_vertex>",
      fragmentShader: "#include <common>\n#include <map_fragment>\n#include <roughnessmap_fragment>\n#include <normal_fragment_maps>",
    };
    material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, undefined as never);
    material.dispose();
    return shader;
  };

  it("reads albedo and detail at one displaced coordinate and never moves paint", () => {
    const surface = new SurfaceDetail(4);
    const { fragmentShader: src, uniforms } = compile(surface);
    expect(src).toContain("textureGrad(map, roadUv, roadDx, roadDy)");
    expect(src).toContain("textureGrad(uSurfaceDetail, roadUv, roadDx, roadDy)");
    expect(src).toContain("* (1.0 - roadPaint)");
    expect(src.indexOf("vec2 kerbUv")).toBeLessThan(src.indexOf("float cobble ="));
    expect(uniforms.uRelief).toBe(surface.relief);
    surface.dispose();
  });

  it("is switched off by the tier, by the setting and for mirrored passes", () => {
    const surface = new SurfaceDetail(4);
    expect(surface.relief.value.z).toBe(0);
    surface.setRelief("ultra");
    expect(surface.relief.value.toArray()).toEqual([6, 10, 20]);
    surface.holdRelief(true);
    expect(surface.relief.value.z).toBe(0);
    surface.holdRelief(false);
    expect(surface.relief.value.z).toBe(20);
    surface.setRelief("low");
    surface.holdRelief(false);
    expect(surface.relief.value.z).toBe(0);
    surface.setTier(0);
    const low = compile(surface).fragmentShader;
    expect(low).not.toContain("reliefMarch");
    expect(low).not.toContain("uSurfaceCobble");
    expect(low).toContain("float cobble =");
    surface.dispose();
  });
});
