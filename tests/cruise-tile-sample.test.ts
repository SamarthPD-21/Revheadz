import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { World } from "../components/cruise/world";
import { ROAD_HALF, STEP, roadHalfAt } from "../lib/cruise/road";
import { Landscape, RoadDistance, WILD_M } from "../lib/cruise/terrain";
import { lin, sampleTileRow } from "../lib/cruise/tileSample";

const TILE = 160, RES = 40;

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("tile ground sampling", () => {
  it("matches the heights and colours a world builds, bit for bit", () => {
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
    const built = world.takeFresh()[0].data;

    const N = RES + 1, B = N + 2, step = TILE / RES, x0 = ix * TILE, z0 = iz * TILE;
    const dist = new RoadDistance(land.road);
    dist.prepare(x0, z0, x0 + TILE, z0 + TILE, WILD_M);
    const hs = new Float32Array(B * B), cols = new Float32Array(N * N * 3), verge = new Float32Array(N * N);
    const q: [number, number] = [0, 0];
    for (let j = 0; j < B; j++) sampleTileRow(land, dist, x0, z0, step, N, j, hs, cols, verge, q);

    // the loop as it stood inside the world, kept here as the reference
    const rh = new Float32Array(B * B), rc = new Float32Array(N * N * 3), rv = new Float32Array(N * N);
    const ref = new RoadDistance(land.road);
    ref.prepare(x0, z0, x0 + TILE, z0 + TILE, WILD_M);
    for (let j = 0; j < B; j++) for (let i = 0; i < B; i++) {
      const x = x0 + (i - 1) * step, z = z0 + (j - 1) * step;
      ref.terrainQuery(x, z, q);
      if (i >= 1 && j >= 1 && i <= N && j <= N) {
        const g = land.ground(x, z, q[0], q[1], 4, ref.lastS, ref.lastD);
        rh[j * B + i] = g.y;
        rv[(j - 1) * N + i - 1] = q[0] - (ref.lastIndex >= 0 ? roadHalfAt(ref.lastIndex * STEP) : ROAD_HALF);
        const k = ((j - 1) * N + (i - 1)) * 3;
        rc[k] = lin(g.color[0]); rc[k + 1] = lin(g.color[1]); rc[k + 2] = lin(g.color[2]);
      } else rh[j * B + i] = land.height(x, z, q[0], q[1], 4, ref.lastS);
    }
    expect(Array.from(hs)).toEqual(Array.from(rh));
    expect(Array.from(cols)).toEqual(Array.from(rc));
    expect(Array.from(verge)).toEqual(Array.from(rv));
    expect(Array.from(built.hs)).toEqual(Array.from(hs));
    expect(Array.from(built.cols)).toEqual(Array.from(cols));
    world.dispose();
  }, 60_000);
});
