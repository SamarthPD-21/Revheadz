import { describe, expect, it } from "vitest";
import { CruiseScene, type Place } from "../components/cruise/scene";
import { Landscape } from "../lib/cruise/terrain";
import { ROAD_VERSION, rightOf } from "../lib/cruise/road";

function restore(place: Place) {
  const scene: CruiseScene = Object.create(CruiseScene.prototype);
  const land = new Landscape(21);
  Object.assign(scene, { land, world: {}, motion: {}, pt: {} });
  scene.restore(place);
  return { place: scene.placeNow, road: land.road.at(place.s) };
}

describe("cruise saved road", () => {
  it("returns an old road's saved position to its distance and lane on the reshaped road", () => {
    const { place, road } = restore({ x: -900, z: -900, yaw: 2, s: 8000, lane: 5.6 });
    const [rx, rz] = rightOf(road.heading);
    const lane = Math.min(5.6, road.halfWidth! - 0.7);
    expect(place.lane).toBe(lane);
    expect(place.x).toBeCloseTo(road.x + rx * lane, 6);
    expect(place.z).toBeCloseTo(road.z + rz * lane, 6);
    expect(place.yaw).toBe(road.heading);
    expect(place.roadVersion).toBe(ROAD_VERSION);
  });

  it("keeps a current save's free-roam position and heading", () => {
    const saved = { roadVersion: ROAD_VERSION, x: 500, z: -100, yaw: 1.2, s: 8000, lane: 5.6, reached: 8300 };
    expect(restore(saved).place).toEqual(saved);
  });
});
