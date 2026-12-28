import { describe, expect, it } from "vitest";
import { blendPose, copyPose, createPose, type CarPose } from "../lib/cruise/carPose";
import { FixedSteps } from "../lib/cruise/fixedSteps";
import { STEP } from "../lib/sim/Simulation";

function run(steps: FixedSteps, frames: number, dt: (frame: number) => number) {
  let total = 0;
  for (let i = 0; i < frames; i++) {
    const due = steps.advance(dt(i));
    expect(Number.isInteger(due)).toBe(true);
    expect(due).toBeGreaterThanOrEqual(0);
    expect(due).toBeLessThanOrEqual(12);
    expect(steps.alpha).toBeGreaterThanOrEqual(0);
    expect(steps.alpha).toBeLessThanOrEqual(1);
    total += due;
  }
  return total;
}

describe("fixed steps", () => {
  it.each([30, 60, 75, 90, 120, 144, 240])("gives 120 steps a second at %i Hz", (hz) => {
    const steps = new FixedSteps();
    for (let second = 1; second <= 10; second++) {
      expect(run(steps, hz, () => 1 / hz)).toBe(120);
      expect(steps.count).toBe(second * 120);
    }
  });

  it("gives the same steps over 10 s of uneven frames", () => {
    const pattern = [0.004, 0.007, 0.016, 0.033, 0.03, 0.01]; // 0.1 s in all
    const steps = new FixedSteps();
    expect(run(steps, pattern.length * 100, (i) => pattern[i % pattern.length])).toBe(1200);
    expect(steps.count).toBe(1200);
  });

  it("drops the rest of a stall instead of catching up in a burst", () => {
    const steps = new FixedSteps();
    expect(steps.advance(5)).toBe(12);
    expect(steps.advance(0)).toBe(0);
    expect(steps.advance(STEP)).toBe(1);
  });

  it("gives no more than 12 steps for a stall that lands part way through a step", () => {
    const steps = new FixedSteps();
    steps.advance(STEP * 0.9);
    expect(steps.advance(5)).toBe(12);
    expect(steps.alpha).toBeCloseTo(0.9, 6);
  });

  it("reports the left-over share of a step", () => {
    const steps = new FixedSteps();
    expect(steps.advance(STEP * 0.25)).toBe(0);
    expect(steps.alpha).toBeCloseTo(0.25, 9);
    expect(steps.advance(STEP * 1.5)).toBe(1);
    expect(steps.alpha).toBeCloseTo(0.75, 9);
  });

  it.each([-1, NaN, Infinity, -Infinity])("counts a frame time of %d as nothing", (dt) => {
    const steps = new FixedSteps();
    steps.advance(STEP * 1.5);
    const alpha = steps.alpha;
    expect(steps.advance(dt)).toBe(0);
    expect(steps.alpha).toBe(alpha);
    expect(steps.count).toBe(1);
  });

  it("starts again from nothing on reset", () => {
    const steps = new FixedSteps();
    steps.advance(STEP * 2.5);
    steps.reset();
    expect(steps.count).toBe(0);
    expect(steps.alpha).toBe(0);
    expect(steps.advance(STEP * 0.75)).toBe(0);
  });
});

/** A pose with a different value in every field. */
function filled(from: number, wheels = 4): CarPose {
  const v = (i: number) => from + i * 0.137;
  return {
    x: v(1), y: v(2), z: v(3), yaw: v(4), tiltP: v(5), tiltR: v(6), roll: v(7), pitch: v(8),
    heave: v(9), bumpPitch: v(10), bumpRoll: v(11), steer: v(12),
    wheels: Array.from({ length: wheels }, (_, i) => ({ drop: v(13 + i * 4), turned: v(14 + i * 4), compression: v(15 + i * 4), load: v(16 + i * 4) })),
  };
}

describe("car pose", () => {
  it("starts level at the origin, with its own object for each wheel", () => {
    const pose = createPose(2);
    expect(pose).toEqual({
      x: 0, y: 0, z: 0, yaw: 0, tiltP: 0, tiltR: 0, roll: 0, pitch: 0,
      heave: 0, bumpPitch: 0, bumpRoll: 0, steer: 0,
      wheels: [{ drop: 0, turned: 0, compression: 0, load: 0 }, { drop: 0, turned: 0, compression: 0, load: 0 }],
    });
    expect(pose.wheels[0]).not.toBe(pose.wheels[1]);
  });

  it("returns the ends exactly at 0 and 1", () => {
    const a = filled(0.1);
    const b = filled(-7.3);
    const out = createPose(4);
    blendPose(out, a, b, 0);
    expect(out).toEqual(a);
    blendPose(out, a, b, 1);
    expect(out).toEqual(b);
  });

  it("blends every field in between", () => {
    const out = createPose(4);
    blendPose(out, filled(1), filled(2), 0.25);
    const want = filled(1.25);
    const { wheels, ...body } = out;
    for (const key of Object.keys(body) as (keyof typeof body)[]) expect(body[key], key).toBeCloseTo(want[key], 12);
    wheels.forEach((wheel, i) => {
      expect(wheel.drop).toBeCloseTo(want.wheels[i].drop, 12);
      expect(wheel.turned).toBeCloseTo(want.wheels[i].turned, 12);
      expect(wheel.compression).toBeCloseTo(want.wheels[i].compression, 12);
      expect(wheel.load).toBeCloseTo(want.wheels[i].load, 12);
    });
  });

  it.each([[3.1, -3.1], [-3.1, 3.1], [3.1, -3.1 + Math.PI * 4]])("turns the short way from yaw %d to %d, through pi", (from, to) => {
    const a = createPose(0);
    const b = createPose(0);
    const out = createPose(0);
    a.yaw = from;
    b.yaw = to;
    blendPose(out, a, b, 0.5);
    expect(Math.cos(out.yaw)).toBeCloseTo(-1, 12);
    for (let i = 0; i <= 20; i++) {
      blendPose(out, a, b, i / 20);
      expect(Math.cos(out.yaw)).toBeLessThanOrEqual(Math.cos(3.1) + 1e-12);
    }
  });

  it("blends a wheel's rotation through whole turns without wrapping it", () => {
    const a = createPose(1);
    const b = createPose(1);
    const out = createPose(1);
    a.wheels[0].turned = 100;
    b.wheels[0].turned = 110;
    blendPose(out, a, b, 0.5);
    expect(out.wheels[0].turned).toBe(105);
  });

  it("writes into the objects it is given and leaves the sources alone", () => {
    const a = filled(1);
    const b = filled(2);
    const out = createPose(4);
    const list = out.wheels;
    const wheels = [...list];
    const same = () => {
      expect(out.wheels).toBe(list);
      expect(list).toHaveLength(4);
      wheels.forEach((wheel, i) => expect(list[i]).toBe(wheel));
    };
    copyPose(out, a);
    expect(out).toEqual(a);
    same();
    blendPose(out, a, b, 0.5);
    same();
    expect(a).toEqual(filled(1));
    expect(b).toEqual(filled(2));
  });
});
