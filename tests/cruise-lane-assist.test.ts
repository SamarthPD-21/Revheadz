import { describe, expect, it } from "vitest";
import { GroundProbe } from "../lib/cruise/ground";
import { chassisOf, stepHandling, type Motion } from "../lib/cruise/handling";
import { bendsAhead, laneAssist, type Bend, type LaneCar } from "../lib/cruise/laneAssist";
import { LANE_OFFSET, roadHalfAt } from "../lib/cruise/road";
import { Landscape } from "../lib/cruise/terrain";
import { loadConfig } from "./helpers";

const DT = 1 / 60;
/** A right-hander that opens out, then a left-hander that holds a 230 m radius for 160 m. */
const BEND_S = 14300;
const land = new Landscape(8);
land.road.ensure(BEND_S + 2000);
const probe = new GroundProbe(land);

/** `held`: the furthest each strays from its lane through the bends at 80 km/h, m. */
const CARS = [
  { name: "a saloon", id: "supra_mk4", width: 1.81, length: 4.52, held: 0.18 },
  { name: "a bike", id: "panigale_v4", width: 0.8, length: 2.2, held: 0.37 },
  { name: "a wide car", id: "ferrari_f2004", width: 2, length: 4.9, held: 0.14 },
];
type Car = (typeof CARS)[number];

/** Sets a car down at arc length `s`, `lane` metres right of the centre line and pointing along the road. */
function setDown(car: Car, lane = LANE_OFFSET, s = BEND_S) {
  const p = land.road.at(s);
  const state: { -readonly [K in keyof LaneCar]: LaneCar[K] } = { x: p.x - Math.sin(p.heading) * lane, z: p.z + Math.cos(p.heading) * lane, yaw: p.heading, r: 0, s, lane, lastSteerAt: -10, time: 0 };
  const chassis = chassisOf(loadConfig(car.id), car.length);
  const motion: Motion = { vy: 0, r: 0, delta: 0 };
  let d = lane;

  /** Drives on at `v` m/s with the driver's `input`, telling `watch` how far across the road the car is each frame. */
  function drive(seconds: number, v: number, input: number, watch?: (d: number) => void) {
    for (let i = 0; i < Math.round(seconds / DT); i++) {
      state.time += DT;
      const steer = laneAssist(state, land.road, chassis, car.width, input, v, DT);
      expect(Math.abs(steer)).toBeLessThanOrEqual(1);
      stepHandling(motion, chassis, { vx: v, steer, accel: 0, mu: 1, assisted: true, bank: 0 }, DT);
      state.r = motion.r;
      state.yaw += motion.r * DT;
      state.x += (Math.cos(state.yaw) * v - Math.sin(state.yaw) * motion.vy) * DT;
      state.z += (Math.sin(state.yaw) * v + Math.cos(state.yaw) * motion.vy) * DT;
      const f = probe.at(state.x, state.z);
      state.s = f.s;
      d = f.d;
      watch?.(d);
    }
  }
  return { state, chassis, drive, across: () => d };
}

describe("lane assist", () => {
  for (const car of CARS) {
    it(`holds ${car.name} in either lane through a bend each way`, () => {
      for (const lane of [LANE_OFFSET, -LANE_OFFSET]) {
        const { state, drive } = setDown(car, lane);
        let furthest = 0;
        drive(24, 80 / 3.6, 0, (d) => { furthest = Math.max(furthest, Math.abs(d - lane)); });
        expect(state.s).toBeGreaterThan(BEND_S + 500);
        expect(state.lane).toBeCloseTo(lane, 9);
        expect(furthest).toBeLessThan(car.held);
      }
    }, 60_000);

    it(`keeps the middle of ${car.name} inside the edge of the road with the wheel held over`, () => {
      for (const side of [1, -1]) {
        const { state, drive } = setDown(car, side * LANE_OFFSET);
        const edge = roadHalfAt(state.s);
        const limit = edge - Math.min(1.05, car.width / 2 + 0.15);
        // the point it steers for always leaves room for the whole car
        expect(limit + car.width / 2).toBeLessThan(edge);
        let out = 0;
        drive(24, 80 / 3.6, side, (d) => {
          out = Math.max(out, side * d);
          expect(side * state.lane).toBeLessThanOrEqual(limit);
        });
        expect(side * state.lane).toBeCloseTo(limit, 9);
        expect(out).toBeGreaterThan(LANE_OFFSET + 0.5);
        expect(out).toBeLessThan(edge);
      }
    }, 60_000);

    it(`takes ${car.name} back to the middle of the lane it is in 1.2 s after the last input`, () => {
      for (const side of [1, -1]) {
        const { state, drive, across } = setDown(car, side * LANE_OFFSET);
        drive(0.5, 80 / 3.6, side);
        const left = state.lane;
        expect(side * left).toBeGreaterThan(LANE_OFFSET + 0.5);
        const letGo = state.time;
        expect(state.lastSteerAt).toBe(letGo);
        drive(1.15, 80 / 3.6, 0);
        expect(state.lane).toBe(left);
        drive(0.1, 80 / 3.6, 0);
        expect(side * state.lane).toBeLessThan(side * left);
        drive(5, 80 / 3.6, 0);
        expect(state.lastSteerAt).toBe(letGo);
        expect(state.lane).toBeCloseTo(side * LANE_OFFSET, 2);
        expect(Math.abs(across() - side * LANE_OFFSET)).toBeLessThan(car.held);
      }
    }, 60_000);
  }

  it("settles in the other lane once steered over the centre line", () => {
    const { state, drive, across } = setDown(CARS[0]);
    while (state.lane > -0.3) drive(DT, 80 / 3.6, -1);
    drive(7, 80 / 3.6, 0);
    expect(state.lane).toBeCloseTo(-LANE_OFFSET, 2);
    expect(across()).toBeLessThan(-1);
  }, 60_000);

  it("changes only the lane and the time of the last input", () => {
    const { state, chassis } = setDown(CARS[0]);
    const before = { ...state, time: 5 };
    state.time = 5;
    laneAssist(state, land.road, chassis, 1.81, 1, 20, DT);
    expect(state).toEqual({ ...before, lane: LANE_OFFSET + 2.4 * DT, lastSteerAt: 5 });
  });
});

describe("bends ahead", () => {
  it("reads the curvature along the lane every 2 m, and at the far end", () => {
    const out: Bend[] = [];
    const s = BEND_S + 280;
    for (const lane of [LANE_OFFSET, -LANE_OFFSET]) {
      bendsAhead(land.road, s, lane, 25, false, out);
      expect(out.map((b) => b.at)).toEqual([0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 25]);
      for (const b of out) {
        const k = land.road.curvatureAt(s + b.at);
        expect(b.curvature).toBeCloseTo(Math.abs(k / (1 - k * lane)), 12);
      }
    }
    // a left-hander is tighter from the left lane
    const left = out[0].curvature;
    expect(left).toBeGreaterThan(bendsAhead(land.road, s, LANE_OFFSET, 25, false, out)[0].curvature);
  });

  it("has none off the road, and reuses the array and its entries", () => {
    const out: Bend[] = [];
    expect(bendsAhead(land.road, BEND_S, LANE_OFFSET, 260, false, out)).toBe(out);
    expect(out).toHaveLength(131);
    const first = out[0];
    bendsAhead(land.road, BEND_S + 40, LANE_OFFSET, 100, false, out);
    expect(out).toHaveLength(51);
    expect(out[0]).toBe(first);
    expect(bendsAhead(land.road, BEND_S, LANE_OFFSET, 260, true, out)).toBe(out);
    expect(out).toHaveLength(0);
  });
});
