/**
 * What a tile worker does with a message, kept apart from the worker's global scope so the same code
 * runs (and is tested) on the main thread: build the ground of one tile and hand back its buffers.
 */

import { GRID_M } from "./ground";
import { STEP } from "./road";
import { Landscape, RoadDistance, WILD_M } from "./terrain";
import { sampleTileRow } from "./tileSample";
import { tileJobCurrent, tileJobKey, type TileJob } from "./tileJob";

const TILE = 160;
const RES = TILE / GRID_M;

export interface TileRequest {
  id: number;
  job: TileJob;
}

/** A tile's heights (with their border), colours and distances from the road edge. */
export interface TileResponse {
  id: number;
  key: string;
  hs: Float32Array;
  cols: Float32Array;
  verge: Float32Array;
}

export const tileResponseTransferables = (r: TileResponse): ArrayBuffer[] =>
  [r.hs.buffer as ArrayBuffer, r.cols.buffer as ArrayBuffer, r.verge.buffer as ArrayBuffer];

/** Builds tiles for one road seed at a time, growing its own copy of the road to what each job saw. */
export class TileBuilder {
  private land: Landscape | null = null;

  build({ id, job }: TileRequest): TileResponse | null {
    if (!this.land || this.land.seed !== job.seed) this.land = new Landscape(job.seed);
    const land = this.land;
    if (!tileJobCurrent(job, land.seed, Infinity)) return null;
    land.road.ensure((job.roadSamples - 1) * STEP);
    const dist = new RoadDistance(land.road);
    const x0 = job.ix * TILE, z0 = job.iz * TILE, step = TILE / RES, N = RES + 1, B = N + 2;
    dist.prepare(x0, z0, x0 + TILE, z0 + TILE, WILD_M);
    const hs = new Float32Array(B * B), cols = new Float32Array(N * N * 3), verge = new Float32Array(N * N);
    const q: [number, number] = [0, 0];
    for (let j = 0; j < B; j++) sampleTileRow(land, dist, x0, z0, step, N, j, hs, cols, verge, q);
    return { id, key: tileJobKey(job), hs, cols, verge };
  }
}
