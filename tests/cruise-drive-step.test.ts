import { describe, expect, it } from "vitest";
import { DriveStep, type DriveControls, type DriveSettings, type DrivenCar } from "../lib/cruise/driveStep";
import { filterSteering } from "../lib/input/steering";
import { runningSim } from "./driveRig";
import { loadConfig } from "./helpers";

const DT = 1 / 60;
const G = 9.81;
const OWN = { abs: true, tc: false, esc: true };
const CHOSEN = { abs: false, tc: true, esc: false };

interface Setup {
  /** A manual gearbox with a clutch pedal unless told otherwise. */
  car?: string;
  kmh?: number;
  setKmh?: number;
  maxKmh?: number;
  settings?: Partial<DriveSettings>;
  /** What the road and the tyres are doing to the car. */
  road?: Partial<DrivenCar>;
}

/** The real simulation on a road the test lays down by hand: level, dry, straight and gripping. */
function setup({ car: id = "muscle_v8", kmh = 0, setKmh = 100, maxKmh = 300, settings, road }: Setup = {}) {
  const cfg = loadConfig(id);
  const sim = runningSim(cfg, 1, kmh);
  const steered: [boolean, boolean][] = [];
  const car: DrivenCar = {
    surface: { offRoad: false, depth: 0, blocked: false },
    grade: 0, traction: 1e5, brakeGrip: 1e5, scrub: 0, escActive: false, lateralAccel: 0,
    carAids: OWN, aids: null,
    bendAhead: () => [],
    syncAutoSteer: (setting, running) => { steered.push([setting, running]); },
    takeImpact: () => null,
    ...road,
  };
  const step = new DriveStep(sim, cfg, car, { setKmh, maxKmh, clockS: 10 });
  const using: DriveSettings = { autopilot: false, gears: "auto", aidsAsBuilt: true, aids: CHOSEN, ...settings };
  const drive = (seconds: number, controls: Partial<DriveControls> = {}) => {
    const held = { throttle: 0, brake: 0, handbrake: false, steer: 0, ...controls };
    for (let i = 0; i < Math.round(seconds / DT); i++) step.before(DT, held, using);
  };
  /** Works the coupling out for this moment without moving the car on. */
  const look = (controls: Partial<DriveControls> = {}) => step.before(0, { throttle: 0, brake: 0, handbrake: false, steer: 0, ...controls }, using);
  return { sim, car, step, drive, look, steered, massKg: sim.model!.massKg };
}

describe("the autopilot's set speed", () => {
  const autopilot = { autopilot: true };

  it("rises and falls by 40 km/h for each second a pedal is held", () => {
    const up = setup({ kmh: 80, settings: autopilot });
    up.drive(1, { throttle: 1 });
    expect(up.step.setKmh).toBeCloseTo(140, 6);
    const down = setup({ kmh: 80, settings: autopilot });
    down.drive(1, { brake: 1 });
    expect(down.step.setKmh).toBeCloseTo(60, 6);
  });

  it("ignores a pedal no more than half down, and both pedals together", () => {
    const { step, drive } = setup({ kmh: 80, settings: autopilot });
    drive(0.5, { throttle: 0.5 });
    drive(0.5, { brake: 0.5 });
    drive(0.5, { throttle: 1, brake: 1 });
    expect(step.setKmh).toBe(100);
  });

  it("goes no lower than 30 km/h", () => {
    const { step, drive } = setup({ kmh: 40, setKmh: 40, settings: autopilot });
    drive(1, { brake: 1 });
    expect(step.setKmh).toBe(30);
  });

  it.each([[240, 240], [400, 320]])("goes no higher than the car or 320 km/h (car: %i)", (maxKmh, most) => {
    const { step, drive } = setup({ kmh: 80, setKmh: most - 10, maxKmh, settings: autopilot });
    drive(1, { throttle: 1 });
    expect(step.setKmh).toBe(most);
  });

  it("stays put while you drive, or while the engine is off", () => {
    const yours = setup({ kmh: 80 });
    yours.drive(0.5, { throttle: 1 });
    expect(yours.step.setKmh).toBe(100);
    const off = setup({ settings: autopilot });
    off.sim.toggleIgnition();
    off.drive(0.5, { throttle: 1 });
    expect(off.step.setKmh).toBe(100);
  });

  it("is the speed the car settles at, whatever the pedals did to set it", () => {
    const { sim, step, drive } = setup({ kmh: 80, setKmh: 80, settings: autopilot });
    drive(0.5, { throttle: 1 });
    drive(40);
    expect(step.setKmh).toBeCloseTo(100, 6);
    expect(Math.abs(sim.state.speedKmh - 100)).toBeLessThan(2);
  });

  it("gives way to a bend ahead", () => {
    const { sim, look } = setup({ kmh: 100, settings: autopilot, road: { bendAhead: () => [{ curvature: 1 / 50, at: 20 }] } });
    look();
    expect(sim.input.throttle).toBe(0);
    expect(sim.input.brake).toBeGreaterThan(0.1);
  });
});

describe("what the ground does to the car", () => {
  /** The drag as a share of the car's weight. */
  const drag = (surface: Partial<DrivenCar["surface"]>, kmh: number) => {
    const { sim, look, massKg } = setup({ kmh, road: { surface: { offRoad: false, depth: 0, blocked: false, ...surface } } });
    look();
    return sim.input.resist! / (massKg * G);
  };

  it("drags harder on soft ground, in shallow water and in deep water", () => {
    expect(drag({}, 60)).toBe(0);
    expect(drag({ airborne: true, offRoad: true }, 60)).toBe(0);
    expect(drag({ offRoad: true }, 60)).toBeCloseTo(0.07, 9);
    expect(drag({ offRoad: true, depth: 0.2 }, 60)).toBeCloseTo(0.35, 9);
    expect(drag({ offRoad: true, depth: 2, blocked: true }, 60)).toBeCloseTo(1.2, 9);
  });

  it("fades out below 15 km/h, except in deep water", () => {
    expect(drag({ offRoad: true }, 6)).toBeCloseTo(0.07 * 6 / 15, 9);
    expect(drag({ offRoad: true, depth: 0.2 }, 0)).toBeCloseTo(0, 9);
    expect(drag({ offRoad: true, depth: 2, blocked: true }, 0)).toBeCloseTo(1.2, 9);
  });

  it("adds what the tyres scrub off", () => {
    const { sim, look, massKg } = setup({ kmh: 60, road: { surface: { offRoad: true, depth: 0, blocked: false }, scrub: 500 } });
    look();
    expect(sim.input.resist).toBeCloseTo(0.07 * G * massKg + 500, 6);
  });

  it("hands on the slope and the grip as they are", () => {
    const { sim, look } = setup({ road: { grade: 0.08, traction: 4200, brakeGrip: 9100 } });
    look();
    expect(sim.input).toMatchObject({ grade: 0.08, traction: 4200, brakeGrip: 9100 });
  });
});

describe("driver aids", () => {
  it("cut the throttle to 40% while stability control is catching the car", () => {
    const { sim, car, look } = setup({ kmh: 60 });
    look({ throttle: 0.9 });
    expect(sim.input.throttle).toBe(0.9);
    (car as { escActive: boolean }).escActive = true;
    look({ throttle: 0.9 });
    expect(sim.input.throttle).toBeCloseTo(0.36, 9);
  });

  it("are the car's own as built", () => {
    const { sim, car, look } = setup({ settings: { aidsAsBuilt: true } });
    look();
    expect(car.aids).toBe(OWN);
    expect(sim.input).toMatchObject({ abs: true, tc: false });
  });

  it("are the chosen ones otherwise", () => {
    const { sim, car, look } = setup({ settings: { aidsAsBuilt: false } });
    look();
    expect(car.aids).toBe(CHOSEN);
    expect(sim.input).toMatchObject({ abs: false, tc: true });
  });
});

describe("stalling", () => {
  /** Brakes to a stop in gear and says whether the engine survived. */
  const brakeToStop = (settings: Partial<DriveSettings>) => {
    const { sim, drive } = setup({ kmh: 40, setKmh: 30, settings });
    drive(5, { brake: 1 });
    return { canStall: sim.canStall, ignition: sim.state.ignition };
  };

  it("happens when you work the gears yourself", () => {
    expect(brakeToStop({ gears: "manual" })).toEqual({ canStall: true, ignition: "off" });
  });

  it("never happens with automatic gears or the autopilot", () => {
    expect(brakeToStop({ gears: "auto" })).toEqual({ canStall: false, ignition: "running" });
    expect(brakeToStop({ gears: "manual", autopilot: true })).toEqual({ canStall: false, ignition: "running" });
  });
});

describe("changing gear", () => {
  it("is done for you with automatic gears or the autopilot, and left to you otherwise", () => {
    const gearAfter = (settings: Partial<DriveSettings>) => {
      const { sim, drive } = setup({ settings });
      drive(1, { throttle: 1 });
      return sim.state.gear;
    };
    expect(gearAfter({ gears: "auto" })).toBe(1);
    expect(gearAfter({ gears: "manual", autopilot: true })).toBe(1);
    expect(gearAfter({ gears: "manual" })).toBe(0);
  });
});

describe("steering", () => {
  it("builds up through the filter, at the speed the car has just reached", () => {
    const { sim, step, drive } = setup({ kmh: 100 });
    let want = 0;
    for (let i = 0; i < 20; i++) {
      drive(DT, { throttle: 1, steer: 1 });
      want = filterSteering(want, 1, sim.state.speedKmh / 3.6, DT);
      expect(step.steer).toBe(want);
    }
    expect(want).toBeGreaterThan(0.3);
  });

  it("tells the car whether the autopilot is on and the engine running", () => {
    const { sim, look, steered } = setup({ settings: { autopilot: true } });
    look();
    sim.toggleIgnition();
    look();
    expect(steered).toEqual([[true, true], [true, false]]);
  });
});

describe("a knock", () => {
  it("costs the car its share of speed", () => {
    const { sim, step, drive } = setup({ kmh: 100 });
    step.impact({ share: 0.5, strength: 6 });
    drive(DT);
    expect(sim.state.speedKmh).toBeGreaterThan(48);
    expect(sim.state.speedKmh).toBeLessThan(51);
  });

  it("is taken from the car, and handed back for the sounds", () => {
    const knock = { share: 0.5, strength: 6 };
    const { sim, step, drive } = setup({ kmh: 100, road: { takeImpact: () => knock } });
    expect(step.impact()).toBe(knock);
    drive(DT);
    expect(sim.state.speedKmh).toBeLessThan(51);
  });

  it("changes nothing when there was none", () => {
    const { sim, step, drive } = setup({ kmh: 100 });
    expect(step.impact()).toBeNull();
    drive(DT);
    expect(sim.state.speedKmh).toBeGreaterThan(98);
  });
});
