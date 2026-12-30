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
 * One row of the wider height halo the fine sky shading reads: `pad` cells beyond the tile each
 * side. The middle is copied from `hs` (the tile's heights with their one-cell border).
 */
export function sampleHaloRow(land: Landscape, dist: RoadDistance, x0: number, z0: number, step: number, n: number, pad: number, j: number, hs: Float32Array, out: Float32Array, q: [number, number]): void {
  const stride = n + 2 * pad;
  for (let i = 0; i < stride; i++) {
    if (i >= pad - 1 && i <= stride - pad && j >= pad - 1 && j <= stride - pad) {
      out[j * stride + i] = hs[(j - pad + 1) * (n + 2) + i - pad + 1];
      continue;
    }
    const x = x0 + (i - pad) * step, z = z0 + (j - pad) * step;
    dist.terrainQuery(x, z, q);
    out[j * stride + i] = land.height(x, z, q[0], q[1], step, dist.lastS);
  }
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

export interface HeightBlocks {
  minX: number; minZ: number; maxX: number; maxZ: number;
  minY: number; maxY: number;
  /** How far the bounds are padded past the sampled ground on every side. */
  margin: number;
  cols: number;
  rows: number;
  min: Float32Array;
  max: Float32Array;
}

export function createHeightBlocks(cols: number, rows: number): HeightBlocks {
  return { minX: 0, minZ: 0, maxX: 0, maxZ: 0, minY: Infinity, maxY: -Infinity, margin: 0, cols, rows, min: new Float32Array(cols * rows), max: new Float32Array(cols * rows) };
}

export function resetHeightBlocks(b: HeightBlocks, minX: number, minZ: number, maxX: number, maxZ: number): void {
  b.minX = minX; b.minZ = minZ; b.maxX = maxX; b.maxZ = maxZ;
  b.margin = 0;
  b.minY = Infinity; b.maxY = -Infinity;
  b.min.fill(Infinity);
  b.max.fill(-Infinity);
}

export function addHeightSample(b: HeightBlocks, x: number, z: number, y: number): void {
  if (y < b.minY) b.minY = y;
  if (y > b.maxY) b.maxY = y;
  const u = (x - b.minX) / Math.max(1e-6, b.maxX - b.minX);
  const v = (z - b.minZ) / Math.max(1e-6, b.maxZ - b.minZ);
  const col = Math.min(b.cols - 1, Math.max(0, Math.floor(u * b.cols)));
  const row = Math.min(b.rows - 1, Math.max(0, Math.floor(v * b.rows)));
  const i = row * b.cols + col;
  if (y < b.min[i]) b.min[i] = y;
  if (y > b.max[i]) b.max[i] = y;
}

/** Fill blocks from a tile height grid (hs has border of 1, size BxB where B=N+2). */
export function fillHeightBlocksFromGrid(
  b: HeightBlocks, hs: Float32Array, N: number, x0: number, z0: number, step: number, margin = 16,
): void {
  const B = N + 2;
  const size = (N - 1) * step;
  resetHeightBlocks(b, x0 - margin, z0 - margin, x0 + size + margin, z0 + size + margin);
  b.margin = margin;
  for (let j = 0; j < N; j++) {
    const z = z0 + j * step;
    for (let i = 0; i < N; i++) {
      const y = hs[(j + 1) * B + i + 1];
      addHeightSample(b, x0 + i * step, z, y);
    }
  }
}

export function finishHeightBlocks(b: HeightBlocks): void {
  if (b.minY === Infinity) { b.minY = 0; b.maxY = 0; }
  for (let i = 0; i < b.min.length; i++) {
    if (b.min[i] === Infinity) { b.min[i] = b.minY; b.max[i] = b.maxY; }
    if (b.max[i] === -Infinity) { b.min[i] = b.minY; b.max[i] = b.maxY; }
  }
}

