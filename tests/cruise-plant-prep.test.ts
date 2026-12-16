import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { World } from "../components/cruise/world";
import { Landscape } from "../lib/cruise/terrain";
import { hash2 } from "../lib/cruise/noise";
import { SCENERY_CELL } from "../lib/cruise/streaming";
import { lin } from "../lib/cruise/tileSample";
import { readyPlants } from "../lib/cruise/plantPrep";

const TILE = 160;

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function run<T>(g: Generator<void, T>): T {
  for (;;) { const r = g.next(); if (r.done) return r.value; }
}

describe("plant preparation", () => {
  it("matches the matrices, colours and ranks a world builds, bit for bit", () => {
    const land = new Landscape(21);
    land.road.ensure(2000);
    const p = land.road.at(1500);
    const ix = Math.floor(p.x / TILE), iz = Math.floor(p.z / TILE);
    const gradient = { addColorStop() {} };
    const context = new Proxy({}, { get: (_, key) => key === "createLinearGradient" || key === "createRadialGradient" ? () => gradient : () => {} });
    vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) });
    vi.spyOn(THREE.TextureLoader.prototype, "load").mockImplementation(() => new THREE.Texture());
    const world = new World(land, 1);
    (world as unknown as { buildTile(ix: number, iz: number): void }).buildTile(ix, iz);
    type Band = { x: number; z: number; mats: Float32Array; cols: Float32Array; fraction: number };
    const tile = (world as unknown as { tiles: Map<string, { plants: Record<string, number[]>; ready: Record<string, Band[]> }> }).tiles.values().next().value!;

    let planted = 0;
    for (const kind of ["pine", "broad", "bush", "rock", "grass", "flower"]) {
      const seed = land.seed + ["pine", "broad", "bush", "rock", "grass", "flower"].indexOf(kind);
      const list = tile.plants[kind];
      planted += list.length;
      // the grouping as it stood inside the world, kept here as the reference
      const cells = new Map<string, number[]>();
      for (let i = 0; i < list.length; i += 8) {
        const key = `${Math.floor(list[i] / SCENERY_CELL)},${Math.floor(list[i + 2] / SCENERY_CELL)}`;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key)!.push(i);
      }
      const ref: Band[] = [];
      for (const [key, cell] of cells) {
        const [x, z] = key.split(",").map(Number);
        const mats = new Float32Array(cell.length * 16), cols = new Float32Array(cell.length * 3);
        cell.forEach((k, i) => {
          new THREE.Matrix4().compose(
            new THREE.Vector3(list[k], list[k + 1], list[k + 2]),
            new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), list[k + 3]),
            new THREE.Vector3().setScalar(list[k + 4]),
          ).toArray(mats, i * 16);
          cols.set([lin(list[k + 5]), lin(list[k + 6]), lin(list[k + 7])], i * 3);
        });
        ref.push({ x: (x + 0.5) * SCENERY_CELL, z: (z + 0.5) * SCENERY_CELL, mats, cols, fraction: hash2(x, z, seed) / 4294967296 });
      }
      const got = run(readyPlants(list, seed));
      const flat = (bands: Band[]) => bands.map((b) => [b.x, b.z, b.fraction, ...b.mats, ...b.cols]);
      expect(flat(got)).toEqual(flat(ref));
      expect(flat(tile.ready[kind])).toEqual(flat(ref));
    }
    expect(planted).toBeGreaterThan(0);
    world.dispose();
  }, 60_000);
});
