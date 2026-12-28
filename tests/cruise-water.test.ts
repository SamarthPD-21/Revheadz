import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { PlanarUniforms } from "../components/cruise/planarReflection";
import { LakeWater, waterGrid } from "../components/cruise/water";
import { WATER_Y } from "../lib/cruise/road";
import { FULL_DEPTH, STILL_DEPTH, WATER_QUALITY, WAVES, waterOrigin, waterSample, waterSlopeWeight, waterStrength } from "../lib/cruise/waterWaves";

it("preserves close slopes and settles grazing or poorly resolved waves", () => {
  expect(waterSlopeWeight(0.4, 10, 0.02)).toBe(1);
  expect(waterSlopeWeight(0.01, 10, 0.02)).toBeLessThan(0.05);
  expect(waterSlopeWeight(0.4, 150, 0.02)).toBeLessThan(waterSlopeWeight(0.4, 80, 0.02));
  expect(waterSlopeWeight(0.4, 250, 0.02)).toBe(0);
  expect(waterSlopeWeight(0.4, 10, 1)).toBeLessThan(waterSlopeWeight(0.4, 10, 0.3));
  expect(waterSlopeWeight(0.4, 10, 2)).toBe(0);
});

const tiers = ["low", "medium", "high", "ultra"] as const;

describe("lake swells", () => {
  it("moves in still weather and stays within 19 cm even with all crests aligned in rain", () => {
    const maximum = WAVES.reduce((sum, w) => sum + w.amplitude, 0) * waterStrength(1, false);
    expect(maximum).toBeLessThan(0.19);
    expect(waterStrength(50, false)).toBe(waterStrength(1, false));
    for (const tier of tiers) {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < 240; i++) {
        const y = waterSample(31, 16, i / 10, 6, 0, false, tier).height;
        lo = Math.min(lo, y);
        hi = Math.max(hi, y);
      }
      expect(hi - lo).toBeGreaterThan(0.08);
      const calm = waterSample(31, 16, 2, 6, 0, false, tier);
      const windy = waterSample(31, 16, 2, 6, 1, false, tier);
      expect(Math.abs(windy.height)).toBeGreaterThan(Math.abs(calm.height));
      expect(Math.abs(windy.height)).toBeLessThanOrEqual(maximum);
    }
  });

  it("keeps rolling slopes in calm weather on every preset", () => {
    for (const tier of tiers) {
      let energy = 0;
      for (let i = 0; i < 240; i++) {
        const { nx, nz } = waterSample(31, 16, i / 10, 6, 0, false, tier);
        energy += nx * nx + nz * nz;
      }
      expect(Math.sqrt(energy / 240)).toBeGreaterThan(0.021);
    }
  });

  it("matches the normal of the displaced surface by finite differences", () => {
    const h = 0.0001;
    for (const tier of tiers) for (const depth of [0.6, 1.4, 4]) {
      const sample = (x: number, z: number) => waterSample(x, z, 12.75, depth, 0.8, false, tier);
      const x = 3180.5, z = -143.25;
      const { nx, ny, nz } = sample(x, z);
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 10);
      expect(-nx / ny).toBeCloseTo((sample(x + h, z).height - sample(x - h, z).height) / (2 * h), 8);
      expect(-nz / ny).toBeCloseTo((sample(x, z + h).height - sample(x, z - h).height) / (2 * h), 8);
    }
  });

  it("meets the physics plane at the bank and in winter", () => {
    const sample = (depth: number, ice = false) => waterSample(8, 2, 9, depth, 1, ice, "ultra");
    for (const p of [sample(-1), sample(STILL_DEPTH), sample(8, true)]) {
      expect(Math.abs(p.height) + Math.abs(p.nx) + Math.abs(p.nz)).toBe(0);
      expect(p.ny).toBe(1);
    }
    expect(sample((STILL_DEPTH + FULL_DEPTH) * 0.5).height).toBeCloseTo(sample(8).height / 2, 10);
    expect(sample(0.5).height).toBeCloseTo(0, 2);
  });
});

function compile(water: LakeWater) {
  const shader = {
    uniforms: {} as Record<string, { value: unknown }>,
    vertexShader: THREE.ShaderLib.standard.vertexShader,
    fragmentShader: THREE.ShaderLib.standard.fragmentShader,
  };
  water.mesh.material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
  return shader;
}

describe("water grid", () => {
  it("keeps every internal edge shared, with upward winding and complete coverage", () => {
    for (const tier of ["low", "medium", "high"] as const) {
      const grid = waterGrid(tier);
      const points = grid.getAttribute("position");
      const index = grid.index!.array;
      const edges = new Map<number, number>();
      function edge(a: number, b: number) {
        const key = Math.min(a, b) * points.count + Math.max(a, b);
        edges.set(key, (edges.get(key) ?? 0) + 1);
      }
      let area = 0, smallest = Infinity;
      for (let i = 0; i < index.length; i += 3) {
        const a = index[i], b = index[i + 1], c = index[i + 2];
        const dx = points.getX(b) - points.getX(a), dz = points.getZ(b) - points.getZ(a);
        const twice = dz * (points.getX(c) - points.getX(a)) - dx * (points.getZ(c) - points.getZ(a));
        smallest = Math.min(smallest, twice);
        area += twice * 0.5;
        edge(a, b);
        edge(b, c);
        edge(c, a);
      }
      expect(smallest).toBe(WATER_QUALITY[tier].spacing ** 2);
      expect(area).toBe(14000 ** 2);
      let bad = 0;
      for (const [key, count] of edges) {
        const a = Math.floor(key / points.count), b = key % points.count;
        const outer = (Math.abs(points.getX(a)) === 7000 && points.getX(a) === points.getX(b))
          || (Math.abs(points.getZ(a)) === 7000 && points.getZ(a) === points.getZ(b));
        if (count !== (outer ? 1 : 2)) bad++;
      }
      expect(bad).toBe(0);
      grid.dispose();
    }
  }, 60_000);

  it("snaps the mesh without shifting the wave phase at a fixed world point", () => {
    const water = new LakeWater(new PlanarUniforms(), 160);
    const geometry = water.mesh.geometry;
    water.animate(5, 1);
    const phase = compile(water).uniforms.uPhase.value as THREE.Vector4;
    for (const x of [-6.1, -5.99, -2.1, 1.99, 2.01, 6]) {
      water.move(x, -x);
      const centre = water.mesh.position;
      expect(centre.toArray()).toEqual([waterOrigin(x), WATER_Y, waterOrigin(-x)]);
      expect(Math.abs(centre.x - x)).toBeLessThanOrEqual(2);
      expect(Math.abs(centre.x % 4)).toBe(0);
      const y = WAVES.slice(0, 3).reduce((sum, w, i) =>
        sum + w.amplitude * Math.sin(w.x * (4 - centre.x) + w.z * (-1 - centre.z) + phase.getComponent(i)), 0);
      expect(y * waterStrength(1, false)).toBeCloseTo(waterSample(4, -1, 5, 8, 1, false, "medium").height, 10);
    }
    expect(water.mesh.geometry).toBe(geometry);
    water.dispose();
  });

  it("copies signed depth from the actual tile lattice, skips collars and clears stale data", () => {
    const water = new LakeWater(new PlanarUniforms(), 160);
    water.resetBed(-4, 12);
    const positions = new Float32Array(42 * 41 * 3);
    positions[1] = WATER_Y + 2;
    positions[(41 * 41 - 1) * 3 + 1] = WATER_Y - 5;
    positions[41 * 41 * 3 + 1] = 200;
    water.addTile(-4, 12, positions);
    const { data, width } = water.bed.image;
    expect(data[80 * width + 80]).toBe(-2);
    expect(data[120 * width + 120]).toBe(5);
    expect(data[121 * width + 80]).toBe(0);
    const version = water.bed.version;
    water.addTile(-1, 12, positions);
    water.move(-580, 1928);
    expect(water.bed.version).toBe(version);
    water.resetBed(-1, 12);
    expect(data[80 * width + 80]).toBe(0);
    water.dispose();
  });

  it("adds shore shading on Medium, then fine ripples and filtered reflections on High and Ultra", () => {
    const water = new LakeWater(new PlanarUniforms(), 160);
    for (const [i, tier] of tiers.entries()) {
      water.setTier(tier);
      const { vertexShader, fragmentShader, uniforms } = compile(water);
      expect(vertexShader).toContain("transformed.y += height");
      expect(vertexShader.match(/vec2 k = vec2/g)).toHaveLength([2, 3, 4, 4][i]);
      // GLSL ES does not convert integer literals to float function arguments.
      const fades = [...vertexShader.matchAll(/envelope\((\d+\.\d+), (\d+\.\d+), rangeField\)/g)];
      expect(fades.map(([, start, end]) => [Number(start), Number(end)])).toEqual(
        WAVES.slice(0, WATER_QUALITY[tier].waves).map(({ reach }) => [reach * 6 / 10, reach]),
      );
      expect(fragmentShader.includes("#define WATER_SHORE")).toBe(i > 0);
      expect(fragmentShader.includes("#define FINE_RIPPLES")).toBe(i > 1);
      expect(fragmentShader).toContain("swell.xy");
      expect(fragmentShader).toContain("longSwell.xy");
      if (i > 1) {
        const mirror = fragmentShader.indexOf("radiance = mix(radiance");
        expect(mirror).toBeGreaterThan(0);
        expect(fragmentShader.indexOf("radiance * reflection")).toBeGreaterThan(mirror);
      }
      expect(!!uniforms.uPlanarMap).toBe(i > 1);
      expect(fragmentShader).toContain("dFdx(vLake.xy)");
      expect(fragmentShader).toContain("smoothstep(20.0, 220.0, dist)");
      expect(fragmentShader).toContain("mix(lakeUp, surface, slopeWeight)");
      expect(fragmentShader).toContain("mix(elevation, ray.y");
      expect(fragmentShader).toContain("ray.y = max(");
      water.freeze(true);
      water.animate(9, 1);
      expect(uniforms.uStrength.value).toBe(0);
      water.freeze(false);
      expect(uniforms.uStrength.value).toBe(waterStrength(1, false));
    }
    water.dispose();
  });
});
