import { describe, expect, it } from "vitest";
import {
  SUSPENSION_DAMPING, SUSPENSION_FREQUENCY, SUSPENSION_TRAVEL,
  buildSuspension, createSuspension, resetSuspension, stepSuspension,
  suspensionClass, suspensionTravel,
  type SuspensionChassis, type SuspensionConfig, type SuspensionState, type SuspensionStep,
  type VehicleClass, type WheelSamples, type WheelSpotLike,
} from "../lib/cruise/suspension";

const G = 9.81;
const DT = 1 / 60;

const ROAD_SPOTS: WheelSpotLike[] = [
  { x: 1.4, z: -0.775, front: true, r: 0.32 },
  { x: 1.4, z: 0.775, front: true, r: 0.32 },
  { x: -1.2, z: -0.775, front: false, r: 0.32 },
  { x: -1.2, z: 0.775, front: false, r: 0.32 },
];
const BIKE_SPOTS: WheelSpotLike[] = [
  { x: 0.725, z: 0, front: true, r: 0.3 },
  { x: -0.725, z: 0, front: false, r: 0.3 },
];

const ROAD: SuspensionChassis = {
  massKg: 1500, front: 0.55, cgHeight: 0.5, wheelbase: 2.6, track: 1.55, rollFront: 0.58, bike: false,
};
const FORMULA: SuspensionChassis = {
  massKg: 750, front: 0.45, cgHeight: 0.3, wheelbase: 3.0, track: 1.5, rollFront: 0.55, bike: false,
};
const BIKE: SuspensionChassis = {
  massKg: 220, front: 0.5, cgHeight: 0.72, wheelbase: 1.45, track: 0.5, rollFront: 0.5, bike: true,
};

function samples(wheels: number, height = 0): WheelSamples {
  return {
    height: new Float64Array(wheels).fill(height),
    rough: new Float64Array(wheels),
    compression: new Float64Array(wheels),
    velocity: new Float64Array(wheels),
    spring: new Float64Array(wheels),
    damping: new Float64Array(wheels),
    load: new Float64Array(wheels),
    share: new Float64Array(wheels),
    contact: new Uint8Array(wheels),
    supportedWeight: 0,
    bottomed: false,
  };
}

interface Rig {
  state: SuspensionState;
  contacts: WheelSamples;
  spots: WheelSpotLike[];
  chassis: SuspensionChassis;
  formula: boolean;
  config: SuspensionConfig;
  step(dt?: number, overrides?: Partial<SuspensionStep>): void;
}

function rig(chassis: SuspensionChassis = ROAD, spots: WheelSpotLike[] = ROAD_SPOTS, formula = false): Rig {
  const state = createSuspension(spots.length);
  const contacts = samples(spots.length);
  const input = (dt: number, overrides?: Partial<SuspensionStep>): SuspensionStep => ({
    baseY: 0, tiltP: 0, tiltR: 0, dt, ...overrides,
  });
  stepSuspension(state, contacts, spots, chassis, formula, input(0));
  return {
    state, contacts, spots, chassis, formula,
    config: state.config!,
    step(dt = DT, overrides) {
      stepSuspension(state, contacts, spots, chassis, formula, input(dt, overrides));
    },
  };
}

function sum(values: ArrayLike<number>): number {
  let total = 0;
  for (let i = 0; i < values.length; i++) total += values[i];
  return total;
}

describe("cruise suspension", () => {
  it("does not pump the dampers when the support plane rises steadily", () => {
    const test = rig();
    for (let i = 1; i <= 60; i++) {
      test.contacts.height.fill(i * 0.04);
      test.step(DT, { baseY: i * 0.04 });
    }
    expect(test.state.height).toBeCloseTo(0, 10);
    expect(sum(test.contacts.damping)).toBeCloseTo(0, 9);
    expect(test.contacts.supportedWeight).toBeCloseTo(test.config.weight, 8);
  });

  it("picks a class's travel, spring rate and dampers from the chassis", () => {
    expect(suspensionClass(ROAD)).toBe("road");
    expect(suspensionClass(FORMULA, true)).toBe("formula");
    expect(suspensionClass(FORMULA)).toBe("formula");
    expect(suspensionClass(BIKE, true)).toBe("bike");
    expect(suspensionTravel(ROAD)).toBe(SUSPENSION_TRAVEL.road);
    expect(suspensionTravel(FORMULA, true)).toBe(SUSPENSION_TRAVEL.formula);
    expect(suspensionTravel(BIKE)).toBe(SUSPENSION_TRAVEL.bike);
    expect(SUSPENSION_TRAVEL.road).toBeGreaterThan(SUSPENSION_TRAVEL.formula);
    expect(SUSPENSION_TRAVEL.formula).toBe(SUSPENSION_TRAVEL.bike);

    for (const [kind, chassis, spots, formula] of [
      ["road", ROAD, ROAD_SPOTS, false],
      ["formula", FORMULA, ROAD_SPOTS, true],
      ["bike", BIKE, BIKE_SPOTS, false],
    ] as [VehicleClass, SuspensionChassis, WheelSpotLike[], boolean][]) {
      const config = buildSuspension(spots, chassis, formula);
      expect(config.vehicleClass).toBe(kind);
      expect(config.omega).toBe(SUSPENSION_FREQUENCY[kind][2]);
      expect(config.omega).toBeGreaterThanOrEqual(SUSPENSION_FREQUENCY[kind][0]);
      expect(config.omega).toBeLessThanOrEqual(SUSPENSION_FREQUENCY[kind][1]);
      expect(config.dampingRatioCompression).toBe(SUSPENSION_DAMPING[kind][0]);
      expect(config.dampingRatioRebound).toBe(SUSPENSION_DAMPING[kind][1]);
      expect(config.corners).toHaveLength(spots.length);
      let staticLoad = 0;
      for (const corner of config.corners) {
        expect(Math.sqrt(corner.k / corner.mass)).toBeCloseTo(config.omega, 9);
        const critical = 2 * Math.sqrt(corner.k * corner.mass);
        expect(corner.dampingCompression / critical).toBeCloseTo(SUSPENSION_DAMPING[kind][0], 9);
        expect(corner.dampingRebound / critical).toBeCloseTo(SUSPENSION_DAMPING[kind][1], 9);
        expect(corner.dampingRebound).toBeGreaterThan(corner.dampingCompression);
        expect(corner.travel).toBe(SUSPENSION_TRAVEL[kind]);
        expect(corner.bumpTravel).toBeGreaterThan(0);
        expect(corner.droopTravel).toBeGreaterThan(0);
        expect(corner.bumpTravel + corner.droopTravel).toBeCloseTo(corner.travel, 12);
        expect(corner.bumpStart).toBeLessThan(corner.bumpTravel);
        expect(corner.bumpRate).toBeGreaterThan(0);
        staticLoad += corner.staticLoad;
      }
      expect(staticLoad).toBeCloseTo(chassis.massKg! * G, 6);
      expect(config.weight).toBeCloseTo(staticLoad, 6);
    }
  });

  it("puts static weight evenly on the axles and corners at rest", () => {
    const { state, contacts, config, step } = rig();
    const front = config.corners.filter((_, i) => ROAD_SPOTS[i].front);
    expect(sum(front.map((c) => c.staticLoad))).toBeCloseTo(config.weight * ROAD.front!, 6);
    expect(config.partner[0]).toBe(1);
    expect(config.partner[1]).toBe(0);
    expect(config.partner[2]).toBe(3);
    expect(config.partner[3]).toBe(2);
    expect([...config.antiRoll].every((v) => v > 0)).toBe(true);
    const bikeConfig = buildSuspension(BIKE_SPOTS, BIKE);
    expect([...bikeConfig.partner].every((v) => v === -1)).toBe(true);
    expect([...bikeConfig.antiRoll].every((v) => v === 0)).toBe(true);

    expect(state.height).toBe(0);
    expect(state.vy).toBe(0);
    expect(state.pitch).toBe(0);
    expect(state.roll).toBe(0);
    expect(contacts.bottomed).toBe(false);
    expect(contacts.supportedWeight).toBeCloseTo(config.weight, 6);
    for (let i = 0; i < 4; i++) {
      expect(contacts.compression[i]).toBe(0);
      expect(contacts.velocity[i]).toBe(0);
      expect(contacts.spring[i]).toBeCloseTo(config.corners[i].staticLoad, 6);
      expect(contacts.damping[i]).toBe(0);
      expect(contacts.load[i]).toBeCloseTo(config.corners[i].staticLoad, 6);
      expect(contacts.share[i]).toBeCloseTo(contacts.load[i] / contacts.supportedWeight, 9);
      expect(contacts.contact[i]).toBe(1);
    }
    expect(sum(contacts.share)).toBeCloseTo(1, 9);

    for (let n = 0; n < 180; n++) step();
    expect(Math.abs(state.height)).toBeLessThan(1e-9);
    expect(Math.abs(state.vy)).toBeLessThan(1e-9);
    expect(Math.abs(state.pitch)).toBeLessThan(1e-9);
    expect(Math.abs(state.roll)).toBeLessThan(1e-9);
    expect(contacts.supportedWeight).toBeCloseTo(config.weight, 6);
    expect(sum(contacts.share)).toBeCloseTo(1, 9);
    expect(contacts.bottomed).toBe(false);
  });

  it.each([
    ["road", ROAD, ROAD_SPOTS, false],
    ["formula", FORMULA, ROAD_SPOTS, true],
    ["bike", BIKE, BIKE_SPOTS, false],
  ] as [string, SuspensionChassis, WheelSpotLike[], boolean][])("stands a %s at rest and keeps its working arrays", (_name, chassis, spots, formula) => {
    const { state, contacts, config, step } = rig(chassis, spots, formula);
    const arrays = { prev: state.prevGround, vel: state.groundVel, load: contacts.load, spring: contacts.spring };
    for (let i = 0; i < 120; i++) step();
    expect(state.config).toBe(config);
    expect(state.prevGround).toBe(arrays.prev);
    expect(state.groundVel).toBe(arrays.vel);
    expect(contacts.load).toBe(arrays.load);
    expect(contacts.spring).toBe(arrays.spring);
    expect(contacts.supportedWeight).toBeCloseTo(config.weight, 5);
    expect(Math.abs(state.height)).toBeLessThan(1e-7);
  });

  it("loads the bumped corner and lifts the body in pitch and roll", () => {
    const { state, contacts, config, step } = rig();
    contacts.height[0] = 0.03;
    step();
    expect(contacts.compression[0]).toBeGreaterThan(0.01);
    expect(contacts.load[0]).toBeGreaterThan(config.corners[0].staticLoad);
    expect(contacts.damping[0]).toBeGreaterThan(0);
    expect(state.height).toBeGreaterThan(0);
    expect(state.pitch).toBeGreaterThan(0);
    expect(state.roll).toBeGreaterThan(0);
    for (let j = 0; j < 4; j++) {
      expect(Number.isFinite(contacts.load[j])).toBe(true);
      expect(contacts.load[j]).toBeGreaterThanOrEqual(0);
      expect(contacts.contact[j]).toBe(1);
    }
    let last = 0;
    for (let i = 0; i < 240; i++) {
      step();
      last = contacts.supportedWeight;
    }
    expect(last).toBeGreaterThan(config.weight * 0.8);
    expect(contacts.supportedWeight).toBeCloseTo(config.weight, 1);
    expect(sum(contacts.share)).toBeCloseTo(1, 9);
    expect(sum(contacts.load)).toBeCloseTo(contacts.supportedWeight, 9);
    expect(Math.abs(state.height)).toBeLessThan(0.05);
    expect(Math.abs(state.pitch)).toBeLessThan(0.15);
    expect(Math.abs(state.roll)).toBeLessThan(0.12);
  });

  it("uses separate compression and rebound damping and a progressive bump stop", () => {
    const compression = rig();
    compression.contacts.height.fill(0.002);
    compression.step(1 / 240);
    expect(compression.contacts.velocity[0]).toBeGreaterThan(0);
    expect(compression.contacts.damping[0]).toBeGreaterThan(0);
    const compressionRate = compression.contacts.damping[0] / compression.contacts.velocity[0];
    expect(compressionRate).toBeCloseTo(compression.config.corners[0].dampingCompression, 2);

    const rebound = rig();
    rebound.contacts.height.fill(-0.002);
    rebound.step(1 / 240);
    expect(rebound.contacts.velocity[0]).toBeLessThan(0);
    expect(rebound.contacts.damping[0]).toBeLessThan(0);
    const reboundRate = rebound.contacts.damping[0] / rebound.contacts.velocity[0];
    expect(reboundRate).toBeCloseTo(rebound.config.corners[0].dampingRebound, 2);
    expect(reboundRate).toBeGreaterThan(compressionRate * 1.5);

    const bump = rig();
    bump.contacts.height.fill(0.35);
    bump.step();
    expect(bump.contacts.bottomed).toBe(true);
    expect(bump.contacts.compression.every((c) => c <= bump.config.corners[0].bumpTravel + 1e-9)).toBe(true);
    expect(bump.contacts.compression.every((c) => c > bump.config.corners[0].bumpStart)).toBe(true);
    const corner = bump.config.corners[0];
    const over = bump.contacts.compression[0] - corner.bumpStart;
    const span = corner.bumpTravel - corner.bumpStart;
    const expected = corner.staticLoad + corner.k * bump.contacts.compression[0] + corner.k * corner.bumpRate * over * over / span;
    expect(bump.contacts.spring[0]).toBeCloseTo(expected, 3);
    expect(Number.isFinite(bump.state.height)).toBe(true);
    expect(Number.isFinite(bump.state.pitch)).toBe(true);
    expect(Number.isFinite(bump.state.roll)).toBe(true);
    expect(Math.abs(bump.state.pitch)).toBeLessThanOrEqual(0.15);
    expect(Math.abs(bump.state.roll)).toBeLessThanOrEqual(0.12);
  });

  it("uses anti-roll bars to share load across each axle and resist body roll", () => {
    const run = (antiRoll: boolean) => {
      const test = rig();
      if (!antiRoll) test.config.antiRoll.fill(0);
      let lastLoads: number[] = [];
      for (let i = 0; i < 120; i++) {
        test.step(DT, { latAccel: 8 });
        lastLoads = [...test.contacts.load];
      }
      return { roll: test.state.roll, loads: lastLoads, state: test.state, contacts: test.contacts };
    };
    const withBars = run(true);
    const withoutBars = run(false);
    expect(withBars.roll).toBeLessThan(-0.005);
    expect(withBars.roll).toBeGreaterThanOrEqual(-0.12);
    expect(Math.abs(withBars.roll)).toBeLessThan(Math.abs(withoutBars.roll));
    // Positive lateral acceleration loads the left side (negative z) more than the right.
    const left = withBars.loads[0] + withBars.loads[2];
    const right = withBars.loads[1] + withBars.loads[3];
    expect(left).toBeGreaterThan(right);
    expect(withBars.contacts.supportedWeight).toBeCloseTo(ROAD.massKg! * G, 1);
    expect(sum(withBars.contacts.share)).toBeCloseTo(1, 9);
  });

  it("stops at droop and bump travel and clamps the body to finite angles", () => {
    const hanging = rig();
    hanging.contacts.height.fill(-1);
    hanging.step();
    for (let i = 0; i < 4; i++) {
      expect(hanging.contacts.contact[i]).toBe(0);
      expect(hanging.contacts.compression[i]).toBeCloseTo(-hanging.config.corners[i].droopTravel, 12);
      expect(hanging.contacts.spring[i]).toBe(0);
      expect(hanging.contacts.damping[i]).toBe(0);
      expect(hanging.contacts.load[i]).toBe(0);
      expect(hanging.contacts.share[i]).toBe(0);
    }
    expect(hanging.contacts.supportedWeight).toBe(0);
    expect(Number.isFinite(hanging.state.height)).toBe(true);
    expect(Number.isFinite(hanging.state.vy)).toBe(true);

    const slammed = rig();
    slammed.contacts.height.fill(0.5);
    for (let i = 0; i < 120; i++) slammed.step(DT, { accel: 1000, latAccel: 1000 });
    expect(slammed.contacts.supportedWeight).toBeGreaterThan(0);
    for (let i = 0; i < 4; i++) {
      const c = slammed.contacts.compression[i];
      expect(c).toBeGreaterThanOrEqual(-slammed.config.corners[i].droopTravel - 1e-9);
      expect(c).toBeLessThanOrEqual(slammed.config.corners[i].bumpTravel + 1e-9);
      expect(Number.isFinite(slammed.contacts.load[i])).toBe(true);
      expect(Number.isFinite(slammed.contacts.spring[i])).toBe(true);
      expect(Number.isFinite(slammed.contacts.damping[i])).toBe(true);
    }
    expect(Math.abs(slammed.state.pitch)).toBeLessThanOrEqual(0.15 + 1e-12);
    expect(Math.abs(slammed.state.roll)).toBeLessThanOrEqual(0.12 + 1e-12);
    expect(Number.isFinite(slammed.state.height)).toBe(true);
    expect(Number.isFinite(slammed.state.vy)).toBe(true);
  });

  it("dives on the brakes, squats under power and moves the load between axles", () => {
    const settle = (accel: number) => {
      const test = rig();
      for (let i = 0; i < 180; i++) test.step(DT, { accel });
      return {
        pitch: test.state.pitch,
        front: test.contacts.load[0] + test.contacts.load[1],
        rear: test.contacts.load[2] + test.contacts.load[3],
        weight: test.contacts.supportedWeight,
      };
    };
    const staticFront = (ROAD.massKg! * G * ROAD.front!);
    const braking = settle(-6);
    const accelerating = settle(6);
    expect(braking.pitch).toBeLessThan(-0.005);
    expect(braking.front).toBeGreaterThan(staticFront);
    expect(braking.rear).toBeLessThan(ROAD.massKg! * G - staticFront);
    expect(accelerating.pitch).toBeGreaterThan(0.005);
    expect(accelerating.rear).toBeGreaterThan(ROAD.massKg! * G - staticFront);
    expect(accelerating.front).toBeLessThan(staticFront);
    expect(braking.weight).toBeCloseTo(ROAD.massKg! * G, 1);
    expect(accelerating.weight).toBeCloseTo(ROAD.massKg! * G, 1);
  });

  it("flies on its droop stops, lands with an impact and settles back to rest", () => {
    const test = rig();
    for (let i = 0; i < 18; i++) test.step(DT, { airborne: true });
    for (let i = 0; i < 4; i++) {
      expect(test.contacts.contact[i]).toBe(0);
      expect(test.contacts.load[i]).toBe(0);
      expect(test.contacts.share[i]).toBe(0);
      expect(test.contacts.compression[i]).toBeGreaterThanOrEqual(-test.config.corners[i].droopTravel - 1e-12);
      expect(test.contacts.compression[i]).toBeLessThan(0);
    }
    expect(test.contacts.supportedWeight).toBe(0);
    expect(test.state.vy).toBe(0);

    const soft = rig();
    for (let i = 0; i < 18; i++) soft.step(DT, { airborne: true });
    soft.step(DT);
    test.step(DT, { landingHit: 8 });
    expect(test.contacts.supportedWeight).toBeGreaterThan(soft.contacts.supportedWeight);
    expect(test.contacts.supportedWeight).toBeGreaterThan(test.config.weight);
    expect(test.contacts.compression[0]).toBeGreaterThan(soft.contacts.compression[0]);
    expect(sum(test.contacts.share)).toBeCloseTo(1, 9);
    expect(test.contacts.contact.some((c) => c === 1)).toBe(true);

    for (let i = 0; i < 240; i++) test.step();
    expect(Math.abs(test.state.height)).toBeLessThan(0.002);
    expect(Math.abs(test.state.vy)).toBeLessThan(0.02);
    expect(Math.abs(test.state.pitch)).toBeLessThan(0.005);
    expect(Math.abs(test.state.roll)).toBeLessThan(0.005);
    expect(test.contacts.supportedWeight).toBeCloseTo(test.config.weight, 0);
    expect(test.contacts.contact.every((c) => c === 1)).toBe(true);
    expect(sum(test.contacts.share)).toBeCloseTo(1, 9);
  });

  it("clears all state on a reset and starts again from static equilibrium", () => {
    const test = rig();
    test.contacts.height[0] = 0.03;
    for (let i = 0; i < 30; i++) test.step(DT, { accel: 4, latAccel: 5 });
    const prev = test.state.prevGround;
    resetSuspension(test.state, 4);
    expect(test.state.prevGround).toBe(prev);
    expect(test.state).toMatchObject({ height: 0, vy: 0, pitch: 0, pitchVel: 0, roll: 0, rollVel: 0, ready: false, config: null, bottomed: false });
    expect([...test.state.prevGround]).toEqual([0, 0, 0, 0]);
    expect([...test.state.groundVel]).toEqual([0, 0, 0, 0]);
    expect([...test.state.workComp]).toEqual([0, 0, 0, 0]);
    expect([...test.state.workLoad]).toEqual([0, 0, 0, 0]);
    test.contacts.height.fill(0);
    test.step(0);
    expect(test.state.height).toBe(0);
    expect(test.contacts.supportedWeight).toBeCloseTo(ROAD.massKg! * G, 6);
    expect(test.contacts.contact.every((c) => c === 1)).toBe(true);
  });

  it.each([
    ["road", ROAD, ROAD_SPOTS, false],
    ["formula", FORMULA, ROAD_SPOTS, true],
    ["bike", BIKE, BIKE_SPOTS, false],
  ] as [string, SuspensionChassis, WheelSpotLike[], boolean][])("recovers from a bump, flight and load reversals on a %s", (_name, chassis, spots, formula) => {
    const { state, contacts, config, step } = rig(chassis, spots, formula);
    contacts.height[0] = 0.012;
    step();
    expect(contacts.load[0]).toBeGreaterThan(config.corners[0].staticLoad);
    expect(contacts.damping[0]).toBeGreaterThan(0);
    contacts.height[0] = 0;
    step();
    expect(contacts.damping[0]).toBeLessThan(0);
    for (const accel of [-3, 3]) {
      for (let i = 0; i < 180; i++) step(DT, { accel });
      expect(state.pitch * accel).toBeGreaterThan(0);
      expect(contacts.supportedWeight).toBeCloseTo(config.weight, 0);
      expect(sum(contacts.share)).toBeCloseTo(1, 9);
    }
    for (let i = 0; i < 30; i++) step(DT, { airborne: true });
    expect(sum(contacts.load)).toBe(0);
    contacts.compression.forEach((c, i) => expect(c).toBeCloseTo(-config.corners[i].droopTravel, 5));
    step(DT, { landingHit: 5 });
    expect(contacts.supportedWeight).toBeGreaterThan(config.weight);
    for (let i = 0; i < 240; i++) step();
    expect(state.height).toBeCloseTo(0, 4);
    expect(contacts.supportedWeight).toBeCloseTo(config.weight, 0);
    resetSuspension(state);
    expect(state.ready).toBe(false);
    expect(state.pitchVel).toBe(0);
  });

  it.each([
    ["road", ROAD, ROAD_SPOTS, false],
    ["formula", FORMULA, ROAD_SPOTS, true],
    ["bike", BIKE, BIKE_SPOTS, false],
  ] as [string, SuspensionChassis, WheelSpotLike[], boolean][])("matches 30, 60 and 120 Hz for a %s", (_name, chassis, spots, formula) => {
    const run = (hz: number) => {
      const test = rig(chassis, spots, formula);
      const s = test.state;
      s.height = 0.015;
      s.vy = -0.2;
      s.pitch = 0.01;
      s.pitchVel = 0.12;
      if (!formula && chassis.bike) {
        s.roll = 0;
        s.rollVel = 0;
      } else {
        s.roll = -0.008;
        s.rollVel = 0.08;
      }
      const frames = Math.round(1.5 * hz);
      const config = s.config;
      const arrays = { comp: test.contacts.compression, load: test.contacts.load };
      for (let i = 0; i < frames; i++) {
        const time = i / hz;
        test.step(1 / hz, { accel: time < 0.5 ? 3 : time < 1 ? -4 : 0, latAccel: time < 1 ? 2 : -3 });
      }
      expect(s.config).toBe(config);
      expect(test.contacts.compression).toBe(arrays.comp);
      expect(test.contacts.load).toBe(arrays.load);
      return {
        height: s.height, vy: s.vy, pitch: s.pitch, pitchVel: s.pitchVel, roll: s.roll, rollVel: s.rollVel,
        comp: [...test.contacts.compression], loads: [...test.contacts.load], shares: [...test.contacts.share],
        supported: test.contacts.supportedWeight, bottomed: test.contacts.bottomed,
      };
    };
    const at30 = run(30);
    const at60 = run(60);
    const at120 = run(120);
    for (const other of [at60, at120]) {
      expect(other.height).toBeCloseTo(at30.height, 9);
      expect(other.vy).toBeCloseTo(at30.vy, 9);
      expect(other.pitch).toBeCloseTo(at30.pitch, 9);
      expect(other.pitchVel).toBeCloseTo(at30.pitchVel, 9);
      expect(other.roll).toBeCloseTo(at30.roll, 9);
      expect(other.rollVel).toBeCloseTo(at30.rollVel, 9);
      expect(other.supported).toBeCloseTo(at30.supported, 6);
      expect(other.bottomed).toBe(at30.bottomed);
      other.comp.forEach((v, i) => expect(v).toBeCloseTo(at30.comp[i], 10));
      other.loads.forEach((v, i) => expect(v).toBeCloseTo(at30.loads[i], 7));
      other.shares.forEach((v, i) => expect(v).toBeCloseTo(at30.shares[i], 7));
    }
  });
});
