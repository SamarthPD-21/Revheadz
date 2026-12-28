/**
 * The ground sampling of a tile build, free of three.js so it can run in a worker: one row of
 * heights (with a one-vertex border), linear colours and distances from the road edge.
 */

import { ROAD_HALF, STEP, roadHalfAt } from "./road";
import type { Landscape, RoadDistance } from "./terrain";

/** Colours are picked as sRGB; vertex and instance colours are linear. */
export const lin = (c: number) => Math.pow(c, 2.2);

/** Height on the same triangle as GroundProbe, given the cell's first vertex and row stride. */
export function tileHeight(hs: Float32Array, i: number, stride: number, u: number, v: number): number {
  const a = hs[i], b = hs[i + 1], c = hs[i + stride], d = hs[i + stride + 1];
  return u + v <= 1 ? a + u * (b - a) + v * (c - a) : d + (1 - u) * (c - d) + (1 - v) * (b - d);
}

/**
 * One far-ground lattice point at (x, z), `step` apart from its neighbours: height then linear
 * colour, written to `out` from `o`. `dist` must be prepared round it.
 */
export function sampleFarPoint(
  land: Landscape, dist: RoadDistance, x: number, z: number, step: number, out: Float32Array, o: number, q: [number, number],
): void {
  dist.terrainQuery(x, z, q);
  const g = land.ground(x, z, q[0], q[1], step, dist.lastS, dist.lastD);
  out[o] = g.y;
  out[o + 1] = lin(g.color[0]); out[o + 2] = lin(g.color[1]); out[o + 3] = lin(g.color[2]);
}

/**
 * Samples row `j` (0 .. N+1) of a tile whose corner is (x0, z0): `hs` is (N+2)² with its border,
 * `cols` and `verge` are N² (colours three per vertex). `dist` must be prepared for the tile.
 */
export function sampleTileRow(
  land: Landscape, dist: RoadDistance, x0: number, z0: number, step: number, N: number, j: number,
  hs: Float32Array, cols: Float32Array, verge: Float32Array, q: [number, number],
): void {
  const B = N + 2;
  for (let i = 0; i < B; i++) {
    const x = x0 + (i - 1) * step;
    const z = z0 + (j - 1) * step;
    dist.terrainQuery(x, z, q);
    if (i >= 1 && j >= 1 && i <= N && j <= N) {
      const g = land.ground(x, z, q[0], q[1], step, dist.lastS, dist.lastD);
      hs[j * B + i] = g.y;
      verge[(j - 1) * N + i - 1] = q[0] - (dist.lastIndex >= 0 ? roadHalfAt(dist.lastIndex * STEP) : ROAD_HALF);
      const k = ((j - 1) * N + (i - 1)) * 3;
      cols[k] = lin(g.color[0]); cols[k + 1] = lin(g.color[1]); cols[k + 2] = lin(g.color[2]);
    } else hs[j * B + i] = land.height(x, z, q[0], q[1], step, dist.lastS);
  }
}
