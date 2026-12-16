import { describe, expect, it } from "vitest";
import { ROAD_VERSION } from "../lib/cruise/road";
import { snapshotCovers, roadRevision, roadRevisionKey, snapshotRevision, snapshotRoad, snapshotTransferables } from "../lib/cruise/roadSnapshot";
import { Landscape } from "../lib/cruise/terrain";

describe("road snapshot", () => {
  it("copies every laid sample exactly and leaves the road unchanged", () => {
    const land = new Landscape(21);
    land.road.ensure(1500);
    const before = land.road.samples;
    const snap = snapshotRoad(land.road, 21);
    expect(land.road.samples).toBe(before);
    expect(snap.samples).toBe(before);
    for (let i = 0; i < snap.samples; i++) {
      expect([snap.xs[i], snap.ys[i], snap.zs[i]]).toEqual(land.road.sample(i));
    }
  });

  it("grows by extension: a longer snapshot agrees with a shorter one", () => {
    const land = new Landscape(5);
    land.road.ensure(600);
    const short = snapshotRoad(land.road, 5);
    land.road.ensure(2400);
    const long = snapshotRoad(land.road, 5);
    expect(long.samples).toBeGreaterThan(short.samples);
    expect(Array.from(long.xs.subarray(0, short.samples))).toEqual(Array.from(short.xs));
    expect(Array.from(long.ys.subarray(0, short.samples))).toEqual(Array.from(short.ys));
    expect(Array.from(long.zs.subarray(0, short.samples))).toEqual(Array.from(short.zs));
    expect(snapshotCovers(long, snapshotRevision(short))).toBe(true);
    expect(snapshotCovers(short, snapshotRevision(long))).toBe(false);
  });

  it("names revisions by seed, format and length", () => {
    const rev = roadRevision(21, 100);
    expect(roadRevisionKey(rev)).toBe(`21:v${ROAD_VERSION}:r100`);
    expect(roadRevisionKey(rev)).not.toBe(roadRevisionKey(roadRevision(22, 100)));
    expect(roadRevisionKey(rev)).not.toBe(roadRevisionKey(roadRevision(21, 101)));
    const land = new Landscape(21);
    land.road.ensure(200);
    const snap = snapshotRoad(land.road, 21);
    expect(snapshotCovers(snap, rev)).toBe(true);
    expect(snapshotCovers(snap, roadRevision(22, 1))).toBe(false);
    expect(snapshotCovers(snap, { ...rev, roadVersion: ROAD_VERSION + 1 })).toBe(false);
    expect(snapshotTransferables(snap)).toHaveLength(3);
  });
});
