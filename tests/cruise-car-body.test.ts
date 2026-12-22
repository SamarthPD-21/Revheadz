import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { Barriers, barrierAt } from "../lib/cruise/barriers";
import { CarBody, type Controls, type DriveConditions } from "../lib/cruise/carBody";
import { GroundProbe, type Footing } from "../lib/cruise/ground";
import { chassisOf } from "../lib/cruise/handling";
import { KEEP_BEHIND } from "../lib/cruise/progress";
import { LANE_OFFSET, ROAD_VERSION, rightOf } from "../lib/cruise/road";
import { Landscape } from "../lib/cruise/terrain";
import { loadConfig } from "./helpers";

const DT = 1 / 60;
const SIZE = { length: 4.5, width: 1.9 };
const START = 2500;
const land = new Landscape(3);
land.road.ensure(6000);
const chassis = chassisOf(loadConfig("supra_mk4"), SIZE.length);

const LEVEL = { airborne: false, tiltR: 0, heave: { value: 0, velocity: 0 } };
const COAST: Controls = { steer: 0, locked: false, wheelspin: 0 };
const dry = (speed: number): DriveConditions => ({ wet: 0, lightWet: 0, winter: false, snowCover: 0, time: 10, speed, accel: 0, aids: null });

const bodyAt = (start: number, probe: Pick<GroundProbe, "at"> = new GroundProbe(land)) =>
  new CarBody(land, probe, new Barriers(land), chassis, SIZE, start);

/** One frame of driving, as the scene does it: move, look at the ground there, then the progress. */
function step(body: CarBody, v: number) {
  const rail = body.move(COAST, v, DT, dry(v), LEVEL);
  body.findFooting();
  body.followProgress(DT, v, 1);
  return rail;
}

/** A place `across` metres right of the road's centre line at `s`, facing `turned` away from the way it goes. */
function placeAt(s: number, across: number, turned = 0) {
  const p = land.road.at(s);
  const [rx, rz] = rightOf(p.heading);
  return { roadVersion: ROAD_VERSION, x: p.x + rx * across, z: p.z + rz * across, yaw: p.heading + turned, s, lane: across };
}

/** How far across the road the car is, and how squarely it faces along it (1 dead ahead, -1 back). */
function onRoad(body: CarBody) {
  const p = land.road.at(body.s);
  const [rx, rz] = rightOf(p.heading);
  return { across: (body.x - p.x) * rx + (body.z - p.z) * rz, facing: Math.cos(body.yaw - p.heading) };
}

describe("cruise car body", () => {
  it("needs nothing from the renderer", () => {
    expect(readFileSync(path.join(__dirname, "../lib/cruise/carBody.ts"), "utf8")).not.toMatch(/from "(three|.*components\/)/);
  });

  it("sets off in the right-hand lane, facing along the road", () => {
    const body = bodyAt(START);
    expect(body.s).toBe(START);
    expect(onRoad(body).across).toBeCloseTo(LANE_OFFSET, 6);
    expect(onRoad(body).facing).toBeCloseTo(1, 9);
    expect(body.progress.reached).toBe(START);
  });

  it("restores a saved place, standing still, with the road closed as far as it was", () => {
    const body = bodyAt(1500);
    body.motion.vy = 3;
    body.motion.r = 1;
    const saved = { roadVersion: ROAD_VERSION, x: 500, z: -100, yaw: 1.2, s: 4000, lane: -1.4, reached: 4200 };
    body.restore(saved);
    expect(body.placeNow).toEqual(saved);
    expect(body.progress.boundary).toBe(4200 - KEEP_BEHIND);
    expect(body.motion).toMatchObject({ vy: 0, r: 0, delta: 0 });
  });

  it("restores a place saved on an older road by its distance and lane", () => {
    const body = bodyAt(1500);
    body.restore({ x: -900, z: -900, yaw: 2, s: 4000, lane: 1.5 });
    expect(body.s).toBe(4000);
    expect(onRoad(body).across).toBeCloseTo(1.5, 6);
    expect(onRoad(body).facing).toBeCloseTo(1, 9);
  });

  it("returns to the road in the right lane, pointing the way it goes", () => {
    const body = bodyAt(START);
    body.restore(placeAt(START, -30, 2.5));
    body.resetToRoad();
    expect(Math.abs(body.s - START)).toBeLessThan(10);
    expect(body.lane).toBe(LANE_OFFSET);
    expect(onRoad(body).across).toBeCloseTo(LANE_OFFSET, 6);
    expect(onRoad(body).facing).toBeCloseTo(1, 9);
  });

  it("never returns into the closed part of the road", () => {
    const body = bodyAt(START);
    body.progress.advance(START + 1000);
    body.resetToRoad();
    expect(body.s).toBe(START + 1000 - KEEP_BEHIND + 60);
  });

  it("stops at deep water and carries on through the shallows", () => {
    /** Drives straight at water that starts 20 m ahead: how far the car gets in 3 s. */
    const shore = (depth: number) => {
      const from = bodyAt(START);
      const c = Math.cos(from.yaw), sn = Math.sin(from.yaw);
      const along = (x: number, z: number) => (x - from.x) * c + (z - from.z) * sn;
      const at = (x: number, z: number, out = {} as Footing): Footing =>
        Object.assign(out, { y: 0, road: false, s: NaN, d: NaN, dry: 0, depth: along(x, z) > 20 ? depth : 0 });
      const body = bodyAt(START, { at });
      for (let i = 0; i < 180; i++) step(body, 15);
      return { body, gone: along(body.x, body.z) };
    };
    const deep = shore(2);
    expect(deep.body.blocked).toBe(true);
    // the nose is at the edge, to within one step
    const nose = deep.gone + SIZE.length / 2;
    expect(nose).toBeLessThanOrEqual(20);
    expect(nose).toBeGreaterThan(20 - 15 * DT - 0.01);
    const shallow = shore(0.4);
    expect(shallow.body.blocked).toBe(false);
    expect(shallow.gone).toBeGreaterThan(40);
  });

  it("is held at the closed road, slowed but not knocked", () => {
    const body = bodyAt(START);
    body.restore({ ...placeAt(START - KEEP_BEHIND + 60, 1, Math.PI), reached: START });
    let held = 0;
    for (let i = 0; i < 300; i++) {
      step(body, 15);
      const hit = body.takeImpact();
      if (!hit) continue;
      expect(hit).toEqual({ share: 0.6, strength: 0 });
      held++;
    }
    expect(held).toBeGreaterThan(60);
    expect(body.s).toBeGreaterThan(body.progress.boundary + 24);
    expect(body.s).toBeLessThan(body.progress.boundary + 27);
    expect(body.warning).toBe("closed");
    expect(body.progress.reached).toBe(START);
  });

  it("reports the wrong way after a second of it, and stops once it is back on its way", () => {
    const body = bodyAt(START);
    const back = (frames: number) => {
      for (let i = 0; i < frames; i++) {
        body.yaw = land.road.at(body.s).heading + Math.PI;
        step(body, 10);
      }
    };
    back(60);
    expect(body.warning).toBeNull();
    back(30);
    expect(body.warning).toBe("wrong-way");
    body.resetToRoad();
    for (let i = 0; i < 60; i++) step(body, 10);
    expect(body.warning).toBeNull();
  });

  it("carries the closed line forward as it gets further than ever", () => {
    const body = bodyAt(START);
    for (let i = 0; i < 120; i++) step(body, 20);
    expect(body.s).toBeGreaterThan(START + 35);
    expect(body.progress.reached).toBeCloseTo(body.s, 9);
  });

  it("reports the rail it runs into, stays inside it and hands the knock over once", () => {
    const body = bodyAt(START);
    body.yaw += 0.5;
    let rail: ReturnType<typeof step> = null;
    for (let i = 0; i < 120 && !rail; i++) rail = step(body, 25);
    expect(rail!.sparks).toBeGreaterThan(2);
    expect(Math.abs(onRoad(body).across)).toBeLessThan(barrierAt(body.s) - SIZE.width / 2);
    expect(body.jolt).toBeGreaterThan(0);
    const hit = body.takeImpact()!;
    expect(hit.share).toBeLessThan(1);
    expect(hit.strength).toBeGreaterThan(1.5);
    expect(body.takeImpact()).toBeNull();
  });

  it("keeps its lane when the autopilot takes over on the road", () => {
    const body = bodyAt(START);
    body.restore(placeAt(START, -1.5));
    body.lane = LANE_OFFSET;
    expect(body.syncAutoSteer(true, true)).toBe(false);
    expect(body.lane).toBeCloseTo(-1.5, 3);
  });

  it("goes back on the road when the autopilot takes over out in the fields, and says so", () => {
    const body = bodyAt(START);
    body.restore(placeAt(START, 40));
    expect(body.syncAutoSteer(true, true)).toBe(true);
    expect(onRoad(body).across).toBeCloseTo(LANE_OFFSET, 6);
  });

  it("reads the bends ahead only from the road", () => {
    const body = bodyAt(START);
    body.findFooting();
    expect(body.bendAhead(100)).toHaveLength(51);
    body.restore(placeAt(START, 40));
    body.findFooting();
    expect(body.bendAhead(100)).toHaveLength(0);
  });
});
