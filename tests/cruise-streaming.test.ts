import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { Vector3, Matrix4 } from "three";
import { runSlice, sceneryBand } from "../lib/cruise/streaming";
import { snapShadowFocus } from "../lib/cruise/shadows";
import { World } from "../components/cruise/world";
import { Landscape } from "../lib/cruise/terrain";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("world streaming", () => {
  it("stops at the deadline and resumes without losing work", () => {
    let time = 0;
    const built: number[] = [];
    function* tiles() {
      for (let i = 0; i < 20; i++) {
        built.push(i);
        time += 0.25;
        yield;
      }
    }
    const work = tiles();
    expect(runSlice(work, 0, () => time)).toBe(false);
    expect(built).toHaveLength(0);
    expect(runSlice(work, 1, () => time)).toBe(false);
    expect(built).toEqual([0, 1, 2, 3]);
    while (!runSlice(work, 1, () => time)) { /* next frame */ }
    expect(built).toEqual(Array.from({ length: 20 }, (_, i) => i));
  });

  it("keeps solid close scenery and overlaps bands through the next refresh", () => {
    for (const [start, end] of [[63, 75], [83, 95]]) {
      expect(sceneryBand(0, start, end)).toEqual({ near: true, far: false });
      expect(sceneryBand(250, start, end)).toEqual({ near: false, far: true });
      for (let d = start - 32; d <= end + 32; d++) {
        expect(sceneryBand(d, start, end)).toEqual({ near: true, far: true });
      }
    }
  });

  it("publishes terrain tiles and replacements only when complete", () => {
    const gradient = { addColorStop() {} };
    const context = new Proxy({}, { get: (_, key) => key === "createLinearGradient" || key === "createRadialGradient" ? () => gradient : () => {} });
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) });
    vi.spyOn(THREE.TextureLoader.prototype, "load").mockImplementation(() => new THREE.Texture());
    const land = new Landscape(42);
    const world = new World(land, 1);
    const built = world as unknown as {
      buildTileSteps(x: number, z: number): Generator;
      buildFarSteps(x: number, z: number): Generator;
      tiles: Map<string, { mesh: THREE.Mesh }>;
      staleTiles: Set<string>;
      roadNear(x: number, z: number, from: number): boolean;
      roadGrew(from: number): void;
    };
    let time = 0;
    const ground = land.ground.bind(land);
    vi.spyOn(land, "ground").mockImplementation((...args) => { time += 0.005; return ground(...args); });
    const work = built.buildTileSteps(0, 0);
    let slices = 0;
    while (true) {
      const start = time;
      const done = runSlice(work, 0.5, () => time);
      expect(time - start).toBeLessThan(0.9);
      slices++;
      if (done) break;
      expect(built.tiles.has("0,0")).toBe(false);
    }
    expect(slices).toBeGreaterThan(10);
    expect(built.tiles.has("0,0")).toBe(true);
    const previous = built.tiles.get("0,0")!;
    const dispose = vi.spyOn(previous.mesh.geometry, "dispose");
    vi.spyOn(built, "roadNear").mockReturnValue(true);
    built.roadGrew(land.road.samples);
    expect(built.staleTiles.has("0,0")).toBe(true);
    const replacement = built.buildTileSteps(0, 0);
    while (!runSlice(replacement, 0.5, () => time)) {
      expect(built.tiles.get("0,0")).toBe(previous);
      expect(world.group.children).toContain(previous.mesh);
      expect(dispose).not.toHaveBeenCalled();
    }
    expect(built.tiles.get("0,0")).not.toBe(previous);
    expect(world.group.children).not.toContain(previous.mesh);
    expect(dispose).toHaveBeenCalledOnce();
    expect(built.staleTiles.has("0,0")).toBe(false);
    let tileSteps = 0;
    const horizon = vi.spyOn(built, "buildFarSteps");
    vi.spyOn(built, "buildTileSteps").mockImplementation(function* () {
      while (true) {
        tileSteps++;
        time += 0.25;
        yield;
      }
    });
    vi.spyOn(performance, "now").mockImplementation(() => time);
    world.update(800, 0, 1500, 1);
    expect(tileSteps).toBe(4);
    expect(horizon).not.toHaveBeenCalled();
    world.dispose();
  }, 60_000);
});

describe("shadow grid", () => {
  it("holds the light-plane coordinates through subtexel movement", () => {
    const dir = new Vector3(0.4, 0.8, 0.2).normalize();
    const basis = new Matrix4().lookAt(dir, new Vector3(), new Vector3(0, 1, 0));
    const inverse = basis.clone().transpose();
    const texel = 96 / 1024;
    const origin = new Vector3(1200 * texel, 200 * texel, 300).applyMatrix4(basis);
    const a = snapShadowFocus(origin, dir, 96, 1024, new Vector3()).applyMatrix4(inverse);
    const drift = new Vector3(texel * 0.4, -texel * 0.4, 0).applyMatrix4(basis);
    const b = snapShadowFocus(origin.clone().add(drift), dir, 96, 1024, new Vector3()).applyMatrix4(inverse);
    expect(b.x).toBeCloseTo(a.x, 9);
    expect(b.y).toBeCloseTo(a.y, 9);
    const c = snapShadowFocus(origin.clone().add(drift.multiplyScalar(2)), dir, 96, 1024, new Vector3()).applyMatrix4(inverse);
    expect(c.x - a.x).toBeCloseTo(texel, 9);
    expect(c.y - a.y).toBeCloseTo(-texel, 9);
  });
});
