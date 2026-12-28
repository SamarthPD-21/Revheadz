import { expect, it } from "vitest";
import { axle, capacities, contactLoads, ellipseRemaining, relaxSlip } from "../lib/cruise/axle";
import { chassisOf, stepHandling, tyreForce, type Motion } from "../lib/cruise/handling";
import { filterSteering } from "../lib/input/steering";
import { vehicles } from "../lib/vehicles";
import { driveRig } from "./driveRig";
import { loadConfig } from "./helpers";

const supra = chassisOf(loadConfig("supra_mk4"), 4.6);
const off = { tc: false, esc: false, abs: false };

it("mirrors slip and bounds combined force on both sides of the peak", () => {
  for (const used of [0, 0.2, 0.7, 0.99, 1]) {
    for (const angle of [0.01, 0.14, 0.6]) {
      const peak = 4200 * ellipseRemaining(used);
      const force = tyreForce(angle, 4000, peak);
      expect(force).toBeCloseTo(-tyreForce(-angle, 4000, peak), 9);
      expect(used ** 2 + (force / 4200) ** 2).toBeLessThanOrEqual(1);
    }
  }
});

it("relaxes over distance without overshooting or storing slip at rest", () => {
  const first = relaxSlip(0, 1, 20, 0.005);
  expect(first).toBeGreaterThan(0);
  expect(first).toBeLessThan(1);
  expect(relaxSlip(first, 1, 20, 0.005)).toBeCloseTo(relaxSlip(0, 1, 40, 0.005), 10);
  expect(relaxSlip(1, 0, 0, 0.01)).toBe(0);
});

it("loses grip under split loads and limits open drive to the lighter wheel", () => {
  const front = axle(), rear = axle();
  const spots = [{ front: false, z: 1 }, { front: true, z: -1 }, { front: true, z: 1 }, { front: false, z: -1 }];
  const c = { ...supra, diff: "open" as const };
  contactLoads(front, rear, c, spots, Float64Array.of(5000, 3000, 3000, 1000), 0);
  expect(front.load).toBe(rear.load);
  expect(front.effective).toBeGreaterThan(rear.effective);
  expect(rear.driven).toBeCloseTo(2000);
  capacities(rear, c, 1, false);
  expect(rear.drive).toBeLessThan(rear.brake);
  contactLoads(front, rear, c, spots, Float64Array.of(0, 3000, 3000, 0), 40);
  expect(rear.load).toBe(0);
});

it("turns on a short key tap and crosses centre faster on reversal", () => {
  const tap = filterSteering(0, 1, 30, 1 / 60);
  expect(tap).toBeGreaterThan(0.05);
  expect(filterSteering(tap, -1, 30, 1 / 60)).toBeLessThan(0);
  expect(filterSteering(tap, 0, 30, 1 / 60)).toBe(0);
});

it("reverses the direction of yaw when backing up", () => {
  const rig = driveRig({ seed: 3, startS: 2380, hz: 60, car: "supra_mk4" });
  const start = rig.state.yaw;
  rig.run(12, tick => ({ reverse: tick === 0, throttle: 0.6, steer: tick >= 9 ? 1 : 0 }));
  expect(rig.sim.state.gear).toBe(-1);
  expect(rig.state.yaw).toBeLessThan(start - 0.01);
}, 60_000);

it("lets the rear step out under power, then settle on lift and countersteer", () => {
  const trace = (hz: number, awd: boolean) => {
    const c = { ...supra, rearDrive: awd ? 0.6 : 1 };
    const m: Motion = { vy: 0, r: 0, delta: 0 };
    let peak = 0;
    for (let i = 0; i < 3 * hz; i++) {
      const power = i < hz / 2;
      stepHandling(m, c, { vx: 22, steer: power ? 0.8 : i < hz * 2 / 3 ? -0.5 : 0,
        accel: power ? 4 : 0, wheelspin: power ? 0.35 : 0, mu: 0.85, aids: off }, 1 / hz);
      peak = Math.max(peak, Math.abs(m.vy / 22));
    }
    expect(Math.abs(m.r)).toBeLessThan(0.025);
    expect(Math.abs(m.vy)).toBeLessThan(0.3);
    return peak;
  };
  const slip = trace(60, false);
  expect(slip).toBeGreaterThan(0.06);
  expect(trace(60, true)).toBeLessThan(slip);
  expect(Math.abs(trace(144, false) - slip)).toBeLessThan(0.02);
});

it("keeps steering authority when braking into a corner with ABS", () => {
  const rig = driveRig({ car: "subaru_sti", seed: 3, startS: 2380, hz: 60, kmh: 80 });
  const straight = rig.scene.brakeGrip;
  rig.run(2, () => ({ steer: 1 }));
  expect(rig.scene.brakeGrip).toBeLessThan(straight);
  rig.run(2, () => ({ steer: 1, brake: 1 }));
  expect(rig.sim.state.locked).toBeFalsy();
  expect(rig.state.motion.r).toBeGreaterThan(0.05);
  expect(rig.sim.state.speedKmh).toBeLessThan(75);
}, 60_000);

it.each(vehicles)("$id launches, stops, changes lanes and recovers from held digital steering", ({ id }) => {
  const from = { seed: 3, startS: 2380, car: id, hz: 60 };
  const straight = driveRig(from);
  straight.run(18, () => ({ throttle: 1 }));
  expect(straight.sim.state.speedKmh).toBeGreaterThan(20);
  straight.run(36, () => ({ brake: 1 }));
  expect(straight.sim.state.speedKmh).toBe(0);
  expect(Math.abs(straight.state.motion.r)).toBeLessThan(0.01);

  let rig = driveRig({ ...from, seed: 4, startS: 12820, lane: -1.9, kmh: 75 });
  let peakSlip = 0, left = 0, right = 0, hits = 0;
  const watch = (_: number, hit: unknown) => {
    if (hit) hits++;
    const m = rig.state.motion;
    peakSlip = Math.max(peakSlip, Math.abs(Math.atan2(m.vy, rig.sim.state.speedKmh / 3.6)));
    left = Math.min(left, m.r);
    right = Math.max(right, m.r);
  };
  rig.run(12, tick => ({ steer: tick < 3 ? 1 : tick < 6 ? -1 : 0 }), watch);
  expect(right).toBeGreaterThan(0.1);
  expect(left).toBeLessThan(-0.1);
  expect(rig.state.footing!.d).toBeGreaterThan(-1);
  expect(hits).toBe(0);
  rig = driveRig({ ...from, seed: 4, startS: 12820, lane: 3, kmh: 50 });
  rig.run(6, () => ({ steer: -1 }), watch);
  expect(rig.state.motion.r).toBeLessThan(-0.15);
  rig.run(9, () => ({}), watch);
  expect(peakSlip).toBeLessThan(0.22);
  expect(Math.abs(rig.state.motion.r)).toBeLessThan(0.05);
  expect(hits).toBe(0);
}, 60_000);

it("keeps a powered slide catchable with opposite lock, then grips on lift-off", () => {
  const m: Motion = { vy: 0, r: 0, delta: 0 };
  let held = 0;
  for (let i = 0; i < 240; i++) {
    const power = i < 120;
    // Feed in opposite lock as the tail moves out; maintain the same throttle.
    const steer = power ? Math.max(-1, Math.min(0.8, 0.75 + 10 * m.vy / 22 - 0.7 * m.r)) : 0;
    stepHandling(m, supra, { vx: 22, steer, accel: power ? 4 : 0, wheelspin: power ? 0.45 : 0, mu: 0.85, aids: off }, 1 / 60);
    if (i >= 60 && power && steer < 0 && m.vy < -1.5 && m.vy > -5 && m.r > 0) held++;
  }
  expect(held).toBeGreaterThan(45);
  expect(Math.abs(m.vy)).toBeLessThan(0.2);
  expect(Math.abs(m.r)).toBeLessThan(0.02);
});

it("keeps steering reversals consistent across input frame rates", () => {
  function reverse(hz: number) {
    let position = 0.7;
    for (let i = 0; i < hz / 6; i++) position = filterSteering(position, -1, 25, 1 / hz);
    return position;
  }
  expect(reverse(60)).toBeCloseTo(reverse(144), 9);
});

it("uses the chassis fallback for an unlisted vehicle", () => {
  const c = chassisOf({ ...vehicles[0], id: "unlisted" }, 4.5);
  const m: Motion = { vy: 0, r: 0, delta: 0 };
  for (let i = 0; i < 120; i++) stepHandling(m, c, { vx: 20, steer: i < 30 ? 1 : 0, accel: 0, mu: c.tyre }, 1 / 60);
  expect(Math.abs(m.r)).toBeLessThan(0.02);
});
