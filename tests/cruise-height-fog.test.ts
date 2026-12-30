import { describe, expect, it } from "vitest";
import {
  FOG_CELL,
  FOG_GRID,
  FOG_SAMPLES,
  FogTerrain,
  HEIGHT_FOG,
  analyticTransmittance,
  fogConcentration,
  fogDensity,
  fogMist,
  fogMode,
  marchEdge,
  opticalDepth,
  overlapDepth,
  reducedFogDensity,
} from "../lib/cruise/heightFog";
import * as THREE from "three";
import { installAltitudeFog, setMistAir } from "../components/cruise/altitudeFog";
import { CruiseScene } from "../components/cruise/scene";
import { DepthConsumers } from "../lib/cruise/depthConsumers";
import { ScatterInputs, VolumetricPass } from "../components/cruise/volumetricPass";

describe("height fog density", () => {
  it("falls with height above ground", () => {
    const low = fogDensity(0, 1, 1);
    const mid = fogDensity(10, 1, 1);
    const high = fogDensity(60, 1, 1);
    expect(low).toBeGreaterThan(mid);
    expect(mid).toBeGreaterThan(high);
    expect(high).toBeGreaterThan(0);
  });

  it("weights valleys and water more than open ground", () => {
    const open = fogConcentration(0, 0);
    const valley = fogConcentration(1, 0);
    const water = fogConcentration(0, 1);
    const both = fogConcentration(1, 1);
    expect(open).toBeCloseTo(HEIGHT_FOG.base, 5);
    expect(valley).toBeGreaterThan(open);
    expect(water).toBeGreaterThan(open);
    expect(both).toBeGreaterThan(valley);
    expect(both).toBeLessThanOrEqual(1);
  });

  it("gives zero density for zero mist", () => {
    expect(fogDensity(0, 1, 0)).toBe(0);
    expect(fogDensity(10, 0.5, 0)).toBe(0);
  });
});

describe("optical depth integration", () => {
  it("matches a constant-density reference", () => {
    const density = 0.002;
    const end = 200;
    const depth = opticalDepth(() => density, end, 32, 0.5);
    const expected = density * (Math.min(end, HEIGHT_FOG.max) - HEIGHT_FOG.start);
    expect(depth).toBeCloseTo(expected, 1);
  });

  it("returns zero when the march is too short or has no samples", () => {
    expect(opticalDepth(() => 1, HEIGHT_FOG.start, 8)).toBe(0);
    expect(opticalDepth(() => 1, 200, 0)).toBe(0);
  });

  it("is monotonic with distance", () => {
    let last = 0;
    for (const end of [20, 50, 100, 200, 500, 900]) {
      const depth = opticalDepth(() => 0.003, end, 10, 0.5);
      expect(depth).toBeGreaterThanOrEqual(last);
      last = depth;
    }
  });
});

describe("smooth mist", () => {
  // the march is drawn at quarter size: anything that differs texel to texel is enlarged into a weave
  it("marches the same way in every texel", () => {
    const pass = new VolumetricPass(new THREE.PerspectiveCamera(), new THREE.WebGLRenderTarget(1, 1), new ScatterInputs());
    expect(pass.material.fragmentShader).not.toContain("gl_FragCoord");
    pass.dispose();
  });

  it("gives neighbouring rays over a lake nearly the same mist", () => {
    // looking down on the water from 30 m, one quarter-size texel apart
    const through = (slope: number, samples: number) => {
      const end = Math.min(HEIGHT_FOG.max, 30 / slope);
      return Math.exp(-opticalDepth((t) => fogDensity(30 - slope * t, 0.83, 1), end, samples));
    };
    const change = (slope: number, samples: number) => through(slope + 0.0064, samples) - through(slope, samples);
    for (let slope = 0.034; slope < 0.2; slope += 0.0064) {
      // no more step between the two than a finely sampled march has
      expect(Math.abs(change(slope, FOG_SAMPLES.quarter) - change(slope, 400))).toBeLessThan(0.01);
    }
  });
});

describe("transmittance", () => {
  it("is monotonic and bounded", () => {
    let last = 1;
    for (const end of [20, 50, 100, 200, 500]) {
      const t = Math.exp(-opticalDepth(() => 0.004, end, 10, 0.5));
      expect(t).toBeLessThanOrEqual(last);
      expect(t).toBeGreaterThanOrEqual(0);
      last = t;
    }
  });

  it("is identity when density is zero", () => {
    expect(Math.exp(-opticalDepth(() => 0, 300, 10, 0.5))).toBe(1);
  });

  it("rejects near depth by starting past the car", () => {
    const near = Math.exp(-opticalDepth(() => 0.01, HEIGHT_FOG.start + 0.01, 6, 0.5));
    expect(near).toBeGreaterThan(0.999);
    expect(marchEdge(0, 6, 100)).toBe(0);
  });
});

describe("weather and presets", () => {
  it("raises mist at dawn and in rain", () => {
    const clearNoon = fogMist({ haze: 0, rain: 0 }, 45, 12);
    const dawn = fogMist({ haze: 0, rain: 0 }, 2, 6.2);
    const rain = fogMist({ haze: 0, rain: 1 }, 10, 12);
    expect(clearNoon).toBe(0);
    expect(dawn).toBeGreaterThan(0.2);
    expect(rain).toBeGreaterThan(0.4);
  });

  it("selects march only when depth resolves and volumetrics are on", () => {
    expect(fogMode("off", true)).toBe("analytic");
    expect(fogMode("quarter", false)).toBe("analytic");
    expect(fogMode("quarter-enhanced", false)).toBe("analytic");
    expect(fogMode("quarter", true)).toBe("march");
    expect(fogMode("quarter-enhanced", true)).toBe("march");
  });

  it("keeps raymarch sample counts by preset", () => {
    expect(FOG_SAMPLES.off).toBe(0);
    expect(FOG_SAMPLES.quarter).toBe(6);
    expect(FOG_SAMPLES["quarter-enhanced"]).toBe(10);
  });
});

describe("fog overlap", () => {
  it("reduces exponential fog but keeps distant haze", () => {
    const mist = 0.8;
    const overlap = overlapDepth(mist);
    const reduced = reducedFogDensity(0.002, overlap);
    expect(overlap).toBeGreaterThan(0);
    expect(reduced).toBeLessThan(0.002);
    expect(reduced).toBeGreaterThan(0.002 * 0.6);
    expect(reducedFogDensity(0.002, 0)).toBe(0.002);
  });
});

describe("haze laid on by the materials", () => {
  const density = fogDensity(0, 0.8, 0.95);
  const through = (targetY: number, dist: number) => analyticTransmittance(1.5, 0, targetY, dist, density);

  it("fades with distance along the ground and is nothing at zero density", () => {
    expect(through(1.5, 20)).toBeGreaterThan(through(1.5, 300));
    expect(through(1.5, 300)).toBeLessThan(0.6);
    expect(analyticTransmittance(1.5, 0, 1.5, 300, 0)).toBe(1);
  });

  it("lets ridges and upward rays through from the bottom of a misty valley", () => {
    // 30 degrees up, and a ridge 200 m above 800 m off
    expect(through(1.5 + 450, 900)).toBeGreaterThan(0.85);
    expect(through(200, 800)).toBeGreaterThan(0.7);
    expect(through(200, 800)).toBeGreaterThan(through(1.5, 800) + 0.5);
  });

  it("matches a finely stepped march on a sloping ray", () => {
    const steps = 4000, length = 300 - HEIGHT_FOG.start;
    let depth = 0;
    for (let k = 0; k < steps; k++) depth += density * Math.exp(-(2 + (38 * (k + 0.5)) / steps) / HEIGHT_FOG.scale) * (length / steps);
    expect(analyticTransmittance(2, 0, 40, 300, density)).toBeCloseTo(Math.exp(-depth), 4);
  });

  it("reaches every fogged material through one shared uniform", () => {
    installAltitudeFog();
    const standard = THREE.UniformsUtils.clone(THREE.ShaderLib.standard.uniforms);
    const own = THREE.UniformsUtils.merge([THREE.UniformsLib.fog]);
    setMistAir(0.004, 12);
    expect(Array.from(standard.uMistAir.value as Float32Array)).toEqual([Math.fround(0.004), 12]);
    expect(own.uMistAir.value).toBe(standard.uMistAir.value);
    expect(THREE.ShaderChunk.fog_fragment).toContain("uMistAir");
    setMistAir(0, 0);
  });

  it("is set by the scene only when nothing marches it", () => {
    installAltitudeFog();
    const air = THREE.UniformsUtils.clone(THREE.ShaderLib.basic.uniforms).uMistAir.value as Float32Array;
    const post = { marches: false };
    const state = Object.assign(Object.create(CruiseScene.prototype), {
      post,
      world: { fogField: { ready: true }, sampleFogTerrain: () => ({ groundY: 3, concentration: 0.8 }) },
      weather: { haze: 1, rain: 0, cloud: 0 },
      atmo: { light: { elevation: 30 } },
      scene: new THREE.Scene(),
      camera: new THREE.PerspectiveCamera(),
      shownHour: 12,
    }) as unknown as { updateMist(inputs: ScatterInputs): void };
    state.updateMist(new ScatterInputs());
    expect(air[0]).toBeGreaterThan(0);
    expect(air[1]).toBe(3);
    post.marches = true;
    state.updateMist(new ScatterInputs());
    expect(air[0]).toBe(0);
  });
});

describe("pooled ground", () => {
  it("changes gradually between texels", () => {
    const ground = new FogTerrain();
    ground.load(Float32Array.from({ length: FOG_GRID * FOG_GRID }, (_, k) => (k % FOG_GRID) * 3), FOG_GRID, 0, 0);
    const first = ground.sample(40 * FOG_CELL, 40 * FOG_CELL).groundY;
    let last = first;
    for (let x = 1; x <= 2 * FOG_CELL; x++) {
      const next = ground.sample(40 * FOG_CELL + x, 40 * FOG_CELL).groundY;
      expect(Math.abs(next - last)).toBeLessThan(0.2);
      last = next;
    }
    expect(last).toBeGreaterThan(first + 3);
  });
});

describe("shared depth claims", () => {
  it("keeps the depth while anyone holds it and copies it only for a holder that reads", () => {
    const depth = new DepthConsumers();
    expect(depth.held).toBe(false);
    depth.read("flare", true);
    expect(depth.resolves).toBe(false);
    depth.claim("scattering");
    depth.claim("occlusion");
    depth.read("scattering", true);
    expect(depth.resolves).toBe(true);
    depth.release("scattering");
    expect([depth.held, depth.resolves]).toEqual([true, false]);
    depth.release("occlusion");
    expect(depth.held).toBe(false);
  });
});
