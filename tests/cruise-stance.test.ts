import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Footing } from "../lib/cruise/ground";
import { axleSpan, stepPitch, stepStance, wheelContacts, wheelSpots, type Stance, type StanceCar, type WheelSpot } from "../lib/cruise/stance";

const DT = 1 / 60;
const G = 9.81;
/** Axles 1.4 m ahead and 1.2 m behind the middle, wheels 0.75 m out. */
const CAR: WheelSpot[] = [
  { x: 1.4, z: -0.75, front: true, r: 0.32 }, { x: 1.4, z: 0.75, front: true, r: 0.32 },
  { x: -1.2, z: -0.75, front: false, r: 0.32 }, { x: -1.2, z: 0.75, front: false, r: 0.32 },
];
const BIKE: WheelSpot[] = [{ x: 0.7, z: 0, front: true, r: 0.3 }, { x: -0.7, z: 0, front: false, r: 0.3 }];

interface World {
  height?: (x: number, z: number) => number;
  road?: boolean;
  /** Height of the water, m. */
  water?: number;
}

/** A car on some ground, stepped along at its own speed. */
function standing({ height = () => 0, road = true, water = -Infinity }: World, { spots = CAR, bike = false, ...car }: Partial<Omit<StanceCar, "footing" | "chassis">> & { bike?: boolean } = {}) {
  const probe = {
    at: (x: number, z: number, out: Footing) => {
      const y = height(x, z);
      return Object.assign(out, { y, road, s: x, d: z, dry: 0.5, depth: Math.max(0, water - y) });
    },
  };
  const under: Footing = { y: 0, road, s: 0, d: 0, dry: 0, depth: 0 };
  const state: Stance = {
    y: 0, vy: 0, airborne: false, tiltP: 0, tiltR: 0, pitch: 0, pitchVel: 0, roll: 0,
    heave: { value: 0, velocity: 0 }, bumpPitch: { value: 0, velocity: 0 }, bumpRoll: { value: 0, velocity: 0 },
  };
  const at: StanceCar = { x: 0, z: 0, yaw: 0, speed: 0, r: 0, ...car, footing: under, chassis: { bike, wheelbase: 2.6, track: 1.5 }, spots };
  const contacts = wheelContacts(spots.length);
  const step = (dt = DT) => {
    at.x += Math.cos(at.yaw) * at.speed * dt;
    at.z += Math.sin(at.yaw) * at.speed * dt;
    probe.at(at.x, at.z, under);
    return stepStance(state, contacts, at, probe, dt);
  };
  step(0);
  return { state, at, contacts, step };
}

describe("cruise stance", () => {
  it("stands level on flat ground and stays there", () => {
    const { state, step } = standing({ height: () => 12 }, { speed: 30 });
    for (let i = 0; i < 120; i++) expect(step()).toEqual({ jolt: 0, share: 1, strength: 0 });
    expect(state).toMatchObject({ y: 12, vy: 0, airborne: false, tiltP: 0, tiltR: 0, roll: 0, heave: { value: 0, velocity: 0 } });
  });

  it("is put straight down on the ground by a step of no time, from the air or below it", () => {
    for (const y of [40, -40]) {
      const { state, step } = standing({ height: (x, z) => 3 + x * 0.1 + z * 0.2 }, { r: 0.4, speed: 0 });
      Object.assign(state, { y, vy: -20, airborne: true, tiltP: 1, tiltR: 1 });
      expect(step(0)).toEqual({ jolt: 0, share: 1, strength: 0 });
      expect(state.tiltP).toBeCloseTo(Math.atan(0.1), 12);
      expect(state.tiltR).toBeCloseTo(-Math.atan(0.2), 12);
      expect(state.y).toBeCloseTo(3, 1);
      expect(state).toMatchObject({ vy: 0, airborne: false });
    }
  });

  it("tilts nose up on the way uphill and carries the climb as its rising speed", () => {
    const { state, at, step } = standing({ height: (x) => x * 0.15 }, { speed: 20 });
    for (let i = 0; i < 120; i++) step();
    expect(state.tiltP).toBeCloseTo(Math.atan(0.15), 9);
    expect(state.tiltR).toBe(0);
    expect(state.vy).toBeCloseTo(3, 6);
    expect(state.y).toBeCloseTo(at.x * 0.15, 1);
    expect(state.airborne).toBe(false);
  });

  it("never lags behind ground that rises, however suddenly", () => {
    const { state, contacts, step } = standing({ height: (x) => (x > 5 ? 2 : 0) }, { speed: 30 });
    let climbed = false;
    for (let i = 0; i < 30; i++) {
      step();
      const sP = Math.sin(state.tiltP);
      CAR.forEach((w, n) => expect(state.y + w.x * sP).toBeGreaterThanOrEqual(contacts.height[n] - 1e-12));
      climbed ||= state.vy > 5;
    }
    expect(climbed).toBe(true);
    expect(state.vy).toBeLessThanOrEqual(40);
  });

  it("eases over onto a side slope, the higher side up", () => {
    let slope = 0;
    const { state, step } = standing({ height: (_x, z) => z * slope }, { speed: 10 });
    slope = 0.3;
    step();
    expect(state.tiltR).toBeCloseTo(-Math.atan(0.3) * (1 - Math.exp(-18 * DT)), 12);
    for (let i = 0; i < 120; i++) step();
    expect(state.tiltR).toBeCloseTo(-Math.atan(0.3), 9);
    expect(state.tiltP).toBeCloseTo(0, 9);
  });

  it("reads the ground where the tyres are when the car is turned", () => {
    const { state, contacts } = standing({ height: (x, z) => x + z * 100 }, { yaw: Math.PI / 2 });
    // facing +z, its right-hand side is towards -x
    [140.75, 139.25, -119.25, -120.75].forEach((h, i) => expect(contacts.height[i]).toBeCloseTo(h, 9));
    expect(state.tiltP).toBeCloseTo(Math.atan(100), 9);
  });

  it("leaves the ground only when it drops away by more than 6 cm", () => {
    for (const [drop, flies] of [[0.05, false], [0.06, false], [0.063, true], [0.5, true]] as const) {
      let ground = 0;
      const { state, step } = standing({ height: () => ground }, { speed: 20 });
      step();
      ground = -drop;
      step();
      expect(state.airborne, `${drop} m`).toBe(flies);
      expect(state.y).toBeCloseTo(flies ? -0.5 * G * DT * DT : -drop, 12);
    }
  });

  it("flies off a crest, falls freely with its nose dropping, and lands", () => {
    const { state, step } = standing({ height: (x) => (x < 10 ? x * 0.2 : 2 - (x - 10) * 0.3) }, { speed: 30 });
    let frames = 0, landed = 0;
    let vy = 0, tilt = 0, leftAt = 0;
    for (let i = 0; i < 180; i++) {
      const was = state.airborne;
      const { jolt } = step();
      if (state.airborne) {
        if (was) {
          expect(state.vy).toBeCloseTo(vy - G * DT, 12);
        } else if (!landed) leftAt = tilt;
        expect(jolt).toBe(0);
        frames++;
      } else if (was) {
        expect(jolt).toBeGreaterThan(0);
        if (!landed++) expect(tilt).toBeLessThan(leftAt - 0.05);
      }
      vy = state.vy;
      tilt = state.tiltP;
    }
    expect(frames).toBeGreaterThan(30);
    expect(landed).toBeGreaterThan(0);
    expect(state.airborne).toBe(false);
    expect(state.tiltP).toBeCloseTo(-Math.atan(0.3), 3);
  });

  it("lands as hard as it was falling", () => {
    const land = (fall: number) => {
      const { state, step } = standing({});
      Object.assign(state, { airborne: true, y: 0.001, vy: -fall });
      const result = { ...step() };
      expect(state.airborne).toBe(false);
      // (the nose has dipped a touch, and no tyre goes under)
      expect(state.y).toBeGreaterThanOrEqual(0);
      expect(state.y).toBeLessThan(0.05);
      // and it's over with by the next step
      expect(step()).toEqual({ jolt: 0, share: 1, strength: 0 });
      return { ...result, dip: state.pitchVel };
    };
    // a soft one thumps but is no knock
    const soft = land(3);
    expect(soft).toMatchObject({ jolt: 3 / 9, share: 1, strength: 0 });
    expect(soft.dip).toBeLessThan(0);
    expect(soft.dip).toBeGreaterThan(-0.2);
    expect(land(6)).toMatchObject({ share: 1, strength: 0 });
    const hard = land(8);
    expect(hard.jolt).toBeCloseTo(8 / 9, 12);
    expect(hard.share).toBeCloseTo(0.94, 12);
    expect(hard.strength).toBe(4);
    expect(hard.dip).toBeLessThan(soft.dip);
    const worst = land(25);
    expect(worst).toMatchObject({ jolt: 1, share: 0.75, strength: 21 });
    expect(worst.dip).toBeLessThan(hard.dip);
  });

  it("wades with its wheels on the bed, and rides no lower than half a metre under", () => {
    expect(standing({ height: () => -0.3, water: 0 }).state.y).toBe(-0.3);
    expect(standing({ height: () => -2, water: 0 }).state.y).toBe(-0.5);
    // (a dry hollow that deep is just ground)
    expect(standing({ height: () => -2 }).state.y).toBe(-2);
  });

  it("leans a bike into the bend, and rolls a car a little way out of it", () => {
    const bike = standing({ height: (_x, z) => z * 0.3 }, { spots: BIKE, bike: true, speed: 20, r: 0.5 });
    expect(bike.state.roll).toBeCloseTo(Math.atan(10 / G), 12);
    expect(bike.state.tiltR).toBe(0);
    bike.at.r = -0.5;
    bike.step();
    expect(Math.abs(bike.state.roll)).toBeLessThan(Math.atan(10 / G));
    for (let i = 0; i < 180; i++) bike.step();
    expect(bike.state.roll).toBeCloseTo(-Math.atan(10 / G), 6);

    const rollOut = (speed: number, r: number) => {
      const car = standing({}, { speed, r });
      for (let i = 0; i < 120; i++) car.step();
      return car.state.roll;
    };
    const gentle = rollOut(10, 0.5);
    const hard = rollOut(40, 0.5);
    expect(gentle).toBeLessThan(-0.01);
    expect(gentle).toBeGreaterThan(-0.08);
    expect(hard).toBeLessThan(gentle);
    expect(hard).toBeGreaterThanOrEqual(-0.12);
  });

  it("shakes the body over rough ground when it's moving", () => {
    const shaken = (world: World, speed: number) => {
      const { state, step } = standing(world, { speed });
      let most = 0;
      for (let i = 0; i < 120; i++) {
        step();
        most = Math.max(most, Math.abs(state.heave.value) + Math.abs(state.bumpPitch.value) + Math.abs(state.bumpRoll.value));
      }
      return most;
    };
    expect(shaken({ road: false }, 15)).toBeGreaterThan(0.01);
    expect(shaken({ road: false }, 0)).toBe(0);
    expect(shaken({ road: true }, 15)).toBe(0);
  });

  it("writes the ground under each wheel into the same buffer every step", () => {
    const { contacts, at, step } = standing({ height: (x, z) => x * 0.1 + z * 0.01, road: false }, { speed: 10 });
    const { height, rough } = contacts;
    const first = step();
    const was = [...height];
    for (let i = 0; i < 10; i++) expect(step()).toBe(first);
    expect(contacts.height).toBe(height);
    expect(contacts.rough).toBe(rough);
    expect([...height]).not.toEqual(was);
    CAR.forEach((w, i) => expect(height[i]).toBeCloseTo((at.x + w.x) * 0.1 + w.z * 0.01, 12));
    expect([...rough].every((r) => r !== 0)).toBe(true);
  });

  it("stands on the model's own wheels", () => {
    const wheel = (x: number, z: number, front: boolean) => ({ front, r: 0.3, node: { position: { x, y: 0.3, z } } });
    const spots = wheelSpots([wheel(3.6, -0.8, true), wheel(3.5, 0.8, true), wheel(0.9, 0, false)], 4.4);
    expect(spots.map((w) => w.front)).toEqual([true, true, false]);
    [1.4, 1.3, -1.3].forEach((x, i) => expect(spots[i].x).toBeCloseTo(x, 12));
    expect(spots.map((w) => w.z)).toEqual([-0.8, 0.8, 0]);
    expect(axleSpan(spots, 9)).toBeCloseTo(2.65, 12);
    expect(axleSpan(spots.slice(0, 2), 9)).toBe(9);
    expect(axleSpan([], 9)).toBe(9);
  });

  it("stands a model without wheels on the ground under its middle", () => {
    const { state, step } = standing({ height: (x) => 5 + x }, { spots: [], speed: 1 });
    expect(state.y).toBe(5);
    step();
    expect(state).toMatchObject({ y: 5 + DT, tiltP: 0, tiltR: 0 });
  });

  it("squats under power and dives on the brakes, the other way round in reverse", () => {
    const settle = (accel: number, reverse = false, shift = 0) => {
      const state = { pitch: 0, pitchVel: 0 };
      for (let i = 0; i < 300; i++) stepPitch(state, accel, reverse, shift, DT);
      return state.pitch;
    };
    expect(settle(4)).toBeCloseTo(0.0112, 9);
    expect(settle(-4)).toBeCloseTo(-0.0112, 9);
    expect(settle(4, true)).toBeCloseTo(-0.0112, 9);
    expect(settle(0, false, 1)).toBeCloseTo(0.012, 9);
    expect(settle(30)).toBeCloseTo(0.018, 9);
    expect(settle(-30)).toBeCloseTo(-0.026, 9);
    const still = { pitch: 0.01, pitchVel: 0.2 };
    stepPitch(still, 5, false, 0, 0);
    expect(still).toEqual({ pitch: 0.01, pitchVel: 0.2 });
  });

  it("knows nothing of the renderer", () => {
    expect(readFileSync(path.join(__dirname, "../lib/cruise/stance.ts"), "utf8")).not.toMatch(/from "(three|.*components)/);
  });
});
