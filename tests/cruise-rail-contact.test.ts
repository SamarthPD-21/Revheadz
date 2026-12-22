import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { barrierAt } from "../lib/cruise/barriers";
import type { Footing } from "../lib/cruise/ground";
import { railCheck, railResult, type RailCar } from "../lib/cruise/railContact";
import type { RoadPoint } from "../lib/cruise/road";

/** A straight, level road on a slant, so along and across it are never just x and z. */
const HEADING = 0.7;
const S = 1000;
const GROUND = 12;
const RAIL = barrierAt(S);
const cos = Math.cos(HEADING), sin = Math.sin(HEADING);
const alongOf = (x: number, z: number) => x * cos + z * sin;
const acrossOf = (x: number, z: number) => -x * sin + z * cos;

const road = { at: (s: number, out: RoadPoint) => Object.assign(out, { x: (s - S) * cos, y: GROUND, z: (s - S) * sin, heading: HEADING, curvature: 0, grade: 0 }) };
const probe = {
  at: (x: number, z: number, out: Footing) => Object.assign(out, { y: GROUND, road: true, s: S + alongOf(x, z), d: acrossOf(x, z), dry: 0, depth: 0 }),
};
const railed = { has: () => true };
const bare = { has: () => false };

interface Step {
  /** Metres across from the centre line (+ right) before the step. */
  d: number;
  /** Speed along the road and across it (+ right), m/s. */
  along: number;
  across: number;
  dt?: number;
  /** Heading away from the road's; the way it's going unless given. */
  turned?: number;
  bike?: boolean;
  rails?: { has(s: number, side: 1 | -1): boolean };
  ground?: typeof probe;
}

function step({ d, along, across, dt = 1 / 60, turned = Math.atan2(across, along), bike = false, rails = railed, ground = probe }: Step, out = railResult()) {
  const car: RailCar = { x: -sin * d, z: cos * d, yaw: HEADING + turned, width: 1.9, length: 4.6, bike };
  const wx = cos * along - sin * across, wz = sin * along + cos * across;
  const hit = railCheck(out, car, ground, road, rails, car.x + wx * dt, car.z + wz * dt, wx, wz, Math.hypot(along, across));
  return { hit, out, half: bike ? 0.4 : Math.abs(Math.cos(turned)) * 0.95 + Math.abs(Math.sin(turned)) * 2.3 + 0.08 };
}

describe("guardrail contact", () => {
  it.each([1, -1])("stops a car from the road on the road's side of the rail (side %i)", (side) => {
    const { hit, out, half } = step({ d: side * (RAIL - 1.5), along: 25, across: side * 5 });
    expect(hit).toBe(true);
    expect(side * acrossOf(out.x, out.z)).toBeCloseTo(RAIL - half, 9);
    expect(alongOf(out.x, out.z)).toBeCloseTo(25 / 60, 9);
    expect(out.lastD).toBeCloseTo(side * (RAIL - half), 9);
    expect(out.struck).toBe(true);
    // glancing back towards the road, still going its way
    expect(out.glance).toBe(true);
    expect(side * (out.glanceYaw - HEADING)).toBeCloseTo(-Math.atan2(5 * 0.08 + 0.6, 25 * (0.97 - 5 * 0.015)), 9);
    expect(out.share).toBeCloseTo(Math.hypot(25 * 0.895, 0.4) / Math.hypot(25, 5), 9);
    expect(out.strength).toBeCloseTo(5, 9);
    expect(out.jolt).toBeCloseTo(25 / 400, 9);
    // the sparks come off the rail itself, half a metre up
    expect(side * acrossOf(out.sparkX, out.sparkZ)).toBeCloseTo(RAIL, 9);
    expect(out.sparkY).toBe(GROUND + 0.5);
    expect(out.along).toBeCloseTo(25, 9);
    expect([out.dirX, out.dirZ]).toEqual([cos, sin]);
    expect(out.sparks).toBeCloseTo(2 + 15 + Math.hypot(25, 5) * 0.1, 9);
  });

  it.each([1, -1])("stops a car from the field on the field's side of the rail (side %i)", (side) => {
    const { hit, out, half } = step({ d: side * (RAIL + 1.5), along: 25, across: side * -5 });
    expect(hit).toBe(true);
    expect(side * acrossOf(out.x, out.z)).toBeCloseTo(RAIL + half, 9);
    expect(out.strength).toBeCloseTo(5, 9);
    // back out towards the field
    expect(side * (out.glanceYaw - HEADING)).toBeGreaterThan(0);
    expect(side * acrossOf(out.sparkX, out.sparkZ)).toBeCloseTo(RAIL, 9);
  });

  it("scrapes along at under 1.5 m/s into the rail without a knock", () => {
    const scrape = step({ d: RAIL - 1.05, along: 30, across: 1.4 }).out;
    expect(scrape.struck).toBe(true);
    expect(scrape.strength).toBe(0);
    expect(scrape.jolt).toBe(0);
    expect(scrape.share).toBeGreaterThan(0.94);
    expect(scrape.sparks).toBeCloseTo(2 + 1.4 * 3 + Math.hypot(30, 1.4) * 0.1, 9);
    expect(step({ d: RAIL - 1.05, along: 30, across: 1.6 }).out.strength).toBeCloseTo(1.6, 9);
  });

  it("holds a car already moving away from the rail without striking it", () => {
    const { hit, out, half } = step({ d: RAIL - 0.9, along: 20, across: -1, turned: 0 });
    expect(hit).toBe(true);
    expect(acrossOf(out.x, out.z)).toBeCloseTo(RAIL - half, 9);
    expect(out.struck).toBe(false);
  });

  it("takes nearly all the speed out of a head-on hit", () => {
    const { hit, out, half } = step({ d: RAIL - 2.5, along: 0, across: 30 });
    expect(hit).toBe(true);
    expect(half).toBeCloseTo(2.38, 9);
    expect(acrossOf(out.x, out.z)).toBeCloseTo(RAIL - half, 9);
    expect(out.share).toBeCloseTo(0.08, 9);
    expect(out.strength).toBeCloseTo(30, 9);
    expect(out.jolt).toBe(1);
    expect(out.sparks).toBe(40);
    // too slow a bounce to turn the car
    const slow = step({ d: RAIL - 2.4, along: 0, across: 8 }).out;
    expect(slow.struck).toBe(true);
    expect(slow.glance).toBe(false);
  });

  it("lets a bike closer to the rail than a car, whichever way it points", () => {
    const near = { d: RAIL - 0.7, along: 25, across: 3 };
    expect(step({ ...near, bike: true }).hit).toBe(false);
    expect(step(near).hit).toBe(true);
    for (const turned of [0, 0.5, Math.PI / 2]) {
      const { hit, out } = step({ d: RAIL - 0.42, along: 25, across: 3, turned, bike: true });
      expect(hit).toBe(true);
      expect(acrossOf(out.x, out.z)).toBeCloseTo(RAIL - 0.4, 9);
    }
  });

  it.each([1, -1])("catches a step long enough to jump the rail (side %i)", (side) => {
    // 14 m across in one go: from the road to well out in the field, and back
    const outward = step({ d: side * (RAIL - 4), along: 10, across: side * 140, dt: 0.1 });
    expect(outward.hit).toBe(true);
    expect(side * acrossOf(outward.out.x, outward.out.z)).toBeCloseTo(RAIL - outward.half, 9);
    const inward = step({ d: side * (RAIL + 4), along: 10, across: side * -140, dt: 0.1 });
    expect(inward.hit).toBe(true);
    expect(side * acrossOf(inward.out.x, inward.out.z)).toBeCloseTo(RAIL + inward.half, 9);
  });

  it("lets the car through where there is no rail, or no road", () => {
    const over = { d: RAIL - 1.5, along: 25, across: 30, dt: 0.1 };
    const free = step({ ...over, rails: bare });
    expect(free.hit).toBe(false);
    expect(free.out.struck).toBe(false);
    expect(free.out.lastD).toBeCloseTo(RAIL + 1.5, 9);
    // only the side it is on counts
    expect(step({ ...over, rails: { has: (_s, side) => side === -1 } }).hit).toBe(false);
    expect(step({ ...over, rails: { has: (_s, side) => side === 1 } }).hit).toBe(true);
    const wild = { at: (x: number, z: number, out: Footing) => Object.assign(probe.at(x, z, out), { s: NaN, d: NaN }) };
    const lost = step({ ...over, ground: wild });
    expect(lost.hit).toBe(false);
    expect(lost.out.lastD).toBeNaN();
  });

  it("clears the last hit from a reused result", () => {
    const out = railResult();
    expect(step({ d: RAIL - 1.5, along: 25, across: 5 }, out).out.struck).toBe(true);
    expect(step({ d: 0, along: 25, across: 0 }, out).hit).toBe(false);
    expect(out.struck).toBe(false);
    expect(out.lastD).toBeCloseTo(0, 9);
  });

  it("runs without the renderer", () => {
    const source = readFileSync(path.join(__dirname, "../lib/cruise/railContact.ts"), "utf8");
    expect(source).not.toMatch(/from "three|components\//);
  });
});
