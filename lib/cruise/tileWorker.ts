/**
 * What a tile worker does with a message, kept apart from the worker's global scope so the same code
 * runs (and is tested) on the main thread: build the ground of one tile and hand back its buffers.
 */

import { GRID_M } from "./ground";
import { STEP } from "./road";
import { Landscape, RoadDistance, WILD_M } from "./terrain";
import { sampleFarPoint, sampleHaloRow, sampleTileRow } from "./tileSample";
import { tileJobCurrent, tileJobKey, type TileJob } from "./tileJob";

const TILE = 160;
const RES = TILE / GRID_M;

export interface TileRequest {
  id: number;
  job: TileJob;
  /** Width of the height halo to sample too, cells beyond the tile (none when 1 or absent). */
  pad?: number;
}

/** A tile's heights (with their border), colours and distances from the road edge. */
export interface TileResponse {
  id: number;
  key: string;
  hs: Float32Array;
  cols: Float32Array;
  verge: Float32Array;
  halo?: Float32Array;
}

export const tileResponseTransferables = (r: TileResponse): ArrayBuffer[] => {
  const out = [r.hs.buffer as ArrayBuffer, r.cols.buffer as ArrayBuffer, r.verge.buffer as ArrayBuffer];
  if (r.halo) out.push(r.halo.buffer as ArrayBuffer);
  return out;
};

/**
 * Far-ground lattice points to sample: `job.ix, job.iz` is the window's corner lattice point,
 * `size` its width in points, `step` the lattice spacing (m) and `points` the wanted (gx, gz) pairs.
 */
export interface FarRequest {
  far: true;
  id: number;
  job: TileJob;
  size: number;
  step: number;
  points: Int32Array;
}

/** Height then linear colour for each requested point, in order. */
export interface FarResponse {
  far: true;
  id: number;
  data: Float32Array;
}

export type WorkerRequest = TileRequest | FarRequest;
export type WorkerResponse = TileResponse | FarResponse | { id: number; far?: true; stale: true };

/** Builds tiles for one road seed at a time, growing its own copy of the road to what each job saw. */
export class TileBuilder {
  private land: Landscape | null = null;

  /** Answers any request, with the buffers to move back. */
  handle(r: WorkerRequest): [WorkerResponse, ArrayBuffer[]] {
    if ("far" in r) {
      const out = this.buildFar(r);
      return out ? [out, [out.data.buffer as ArrayBuffer]] : [{ id: r.id, far: true, stale: true }, []];
    }
    const out = this.build(r);
    return out ? [out, tileResponseTransferables(out)] : [{ id: r.id, stale: true }, []];
  }

  buildFar({ id, job, size, step, points }: FarRequest): FarResponse | null {
    const land = this.landFor(job);
    if (!land) return null;
    const dist = new RoadDistance(land.road);
    const ox = job.ix * step, oz = job.iz * step;
    dist.prepare(ox, oz, ox + size * step, oz + size * step, WILD_M);
    const data = new Float32Array(points.length * 2);
    const q: [number, number] = [0, 0];
    for (let k = 0; k < points.length; k += 2) sampleFarPoint(land, dist, points[k] * step, points[k + 1] * step, step, data, k * 2, q);
    return { far: true, id, data };
  }

  private landFor(job: TileJob): Landscape | null {
    if (!this.land || this.land.seed !== job.seed) this.land = new Landscape(job.seed);
    if (!tileJobCurrent(job, this.land.seed, Infinity)) return null;
    this.land.road.ensure((job.roadSamples - 1) * STEP);
    return this.land;
  }

  build({ id, job, pad = 1 }: TileRequest): TileResponse | null {
    const land = this.landFor(job);
    if (!land) return null;
    const dist = new RoadDistance(land.road);
    const x0 = job.ix * TILE, z0 = job.iz * TILE, step = TILE / RES, N = RES + 1, B = N + 2;
    dist.prepare(x0, z0, x0 + TILE, z0 + TILE, WILD_M);
    const hs = new Float32Array(B * B), cols = new Float32Array(N * N * 3), verge = new Float32Array(N * N);
    const q: [number, number] = [0, 0];
    for (let j = 0; j < B; j++) sampleTileRow(land, dist, x0, z0, step, N, j, hs, cols, verge, q);
    if (pad <= 1) return { id, key: tileJobKey(job), hs, cols, verge };
    const stride = N + 2 * pad, halo = new Float32Array(stride * stride);
    for (let j = 0; j < stride; j++) sampleHaloRow(land, dist, x0, z0, step, N, pad, j, hs, halo, q);
    return { id, key: tileJobKey(job), hs, cols, verge, halo };
  }
}
