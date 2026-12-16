/**
 * The plain-data shapes a tile build takes in and hands back, kept free of three.js so they can
 * cross a worker boundary: what identifies a build, what it produces, and which buffers move.
 */

import { ROAD_VERSION } from "./road";
import { TERRAIN_VERSION } from "./terrain";

/**
 * A built tile's ground, kept so it never has to be worked out again: heights (with their
 * border), colours, and every tree, bush and rock (grass is cheap to redo from these). Saved
 * in the browser between visits by the cruise screen.
 */
export interface TileData {
  version: number;
  hs: Float32Array;
  cols: Float32Array;
  plants: Record<"pine" | "broad" | "bush" | "rock", Float32Array>;
  /** How much road had been laid when it was built (road laid near it since makes it stale). */
  roadSamples: number;
}

/** Everything that decides what a tile build comes out as. */
export interface TileJob {
  seed: number;
  terrainVersion: number;
  roadVersion: number;
  /** How much road had been laid when the job was made. */
  roadSamples: number;
  ix: number;
  iz: number;
}

export const tileJob = (seed: number, roadSamples: number, ix: number, iz: number): TileJob => ({
  seed, terrainVersion: TERRAIN_VERSION, roadVersion: ROAD_VERSION, roadSamples, ix, iz,
});

export const tileJobKey = (j: TileJob) => `${j.seed}:v${j.roadVersion}:p${j.terrainVersion}:r${j.roadSamples}:${j.ix},${j.iz}`;

/** Is a result for `job` still wanted, given the road seed and how much road exists now? */
export const tileJobCurrent = (job: TileJob, seed: number, roadSamples: number) =>
  job.seed === seed && job.terrainVersion === TERRAIN_VERSION && job.roadVersion === ROAD_VERSION && job.roadSamples <= roadSamples;

/** The buffers of a result, for a transfer list. */
export const tileTransferables = (d: TileData): ArrayBuffer[] =>
  [d.hs, d.cols, d.plants.pine, d.plants.broad, d.plants.bush, d.plants.rock].map((a) => a.buffer as ArrayBuffer);
