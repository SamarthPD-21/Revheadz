/**
 * The laid road as plain typed arrays, so a tile build elsewhere sees the same road the main
 * thread does. A snapshot is identified by its revision: the road seed, the road format and
 * how many samples had been laid. The road only grows, so a longer snapshot of the same seed
 * and format agrees with a shorter one on every sample they share.
 */

import { ROAD_VERSION, type Road } from "./road";

export interface RoadSnapshot {
  seed: number;
  roadVersion: number;
  /** How many samples are laid; sample i sits at arc length i * STEP. */
  samples: number;
  xs: Float64Array;
  ys: Float64Array;
  zs: Float64Array;
}

export interface RoadRevision {
  seed: number;
  roadVersion: number;
  samples: number;
}

export const roadRevision = (seed: number, samples: number): RoadRevision => ({ seed, roadVersion: ROAD_VERSION, samples });

export const roadRevisionKey = (r: RoadRevision) => `${r.seed}:v${r.roadVersion}:r${r.samples}`;

export const snapshotRevision = (s: RoadSnapshot): RoadRevision => ({ seed: s.seed, roadVersion: s.roadVersion, samples: s.samples });

/** Copies the laid samples out of a road (positions and heights; the road keeps growing underneath). */
export function snapshotRoad(road: Road, seed: number): RoadSnapshot {
  const samples = road.samples;
  const xs = new Float64Array(samples), ys = new Float64Array(samples), zs = new Float64Array(samples);
  for (let i = 0; i < samples; i++) [xs[i], ys[i], zs[i]] = road.sample(i);
  return { seed, roadVersion: ROAD_VERSION, samples, xs, ys, zs };
}

/** Does a snapshot cover everything a job made against `rev` needs, on the same road? */
export const snapshotCovers = (s: RoadSnapshot, rev: RoadRevision) =>
  s.seed === rev.seed && s.roadVersion === rev.roadVersion && s.samples >= rev.samples;

export const snapshotTransferables = (s: RoadSnapshot): ArrayBuffer[] => [s.xs.buffer as ArrayBuffer, s.ys.buffer as ArrayBuffer, s.zs.buffer as ArrayBuffer];
