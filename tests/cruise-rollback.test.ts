import { describe, expect, it } from "vitest";
import { Simulation, STEP } from "../lib/sim/Simulation";
import { roadModel } from "../lib/cruise/specs";
import { CruiseScene, type Drive } from "../components/cruise/scene";
import { chassisOf } from "../lib/cruise/handling";
import { vehicles } from "../lib/vehicles";

function hill(id: string, gear: number, grade: number, running = false) {
  const cfg = vehicles.find((v) => v.id === id)!;
  const sim = new Simulation(cfg, () => 0.5);
  sim.model = roadModel(cfg);
  sim.state.gear = gear;
  if (running) {
    sim.toggleIgnition();
    for (let i = 0; i < 180; i++) sim.step(STEP);
  }
  sim.input.grade = grade;
  return sim;
}

const bodySpeed = (sim: Simulation) => sim.state.speedKmh * (sim.state.gear === -1 ? -1 : 1);
const advance = (sim: Simulation, seconds: number) => {
  for (let i = 0; i < seconds / STEP; i++) sim.step(STEP);
};

describe("hill rollback", () => {
  for (const id of ["subaru_sti", "ferrari_f40", "superbike_i4"]) {
    for (const gear of [-1, 0, 1, 4]) {
      it(`${id}, gear ${gear}: gravity never moves an unpowered vehicle uphill`, () => {
        for (const grade of [-0.18, 0.18]) {
          const sim = hill(id, gear, grade);
          advance(sim, 4);
          expect(bodySpeed(sim) * grade).toBeLessThanOrEqual(0);
          if (gear === 0) expect(Math.abs(bodySpeed(sim))).toBeGreaterThan(10);
          else if (gear === -1) expect(Math.abs(bodySpeed(sim))).toBeLessThan(2);
        }
      });
    }
  }
  it("idle in neutral, forward or reverse never supplies uphill power", () => {
    for (const id of ["subaru_sti", "ferrari_f40", "superbike_i4"]) {
      for (const gear of [-1, 0, 1]) {
        for (const grade of [-0.18, 0.18]) {
          const sim = hill(id, gear, grade, true);
          advance(sim, 3);
          expect(bodySpeed(sim) * grade).toBeLessThan(0);
        }
      }
    }
  });
  it("an unpowered torque converter rolls without clutch compression", () => {
    const cfg = vehicles.find((v) => v.gearbox.type === "auto")!;
    for (const gear of [-1, 0, 1]) {
      const sim = hill(cfg.id, gear, 0.18);
      advance(sim, 3);
      expect(bodySpeed(sim)).toBeLessThan(-10);
    }
  });
  it("the scene carries downhill velocity through reverse, neutral and forward selections", () => {
    const cfg = vehicles.find((v) => v.id === "subaru_sti")!;
    for (const gear of [-1, 0, 1]) {
      for (const grade of [-0.18, 0.18]) {
        const sim = hill(cfg.id, gear, grade);
        sim.input.clutch = 1;
        advance(sim, 1);
        const scene = Object.create(CruiseScene.prototype);
        Object.assign(scene, {
          fx: 0, fz: 0, yaw: 0, autoSteer: false, motion: { vy: 0, r: 0, delta: 0 },
          chassis: chassisOf(cfg, 4.5), accelSm: 0, tiltR: 0,
          grip: () => 1, ground: () => ({ loose: false }), railCheck: () => null,
          progress: { ahead: () => 100 }, probe: { at: () => ({ depth: 0 }) }, car: { length: 4.5 },
        });
        const moving = scene as unknown as { fx: number; drive: (drive: Drive, v: number, dt: number) => void };
        moving.drive({ speedKmh: sim.state.speedKmh, reverse: gear === -1, throttle: 0, brake: 0, wheelspin: 0, locked: false, steer: 0, ignition: false }, sim.state.speedKmh / 3.6, STEP);
        expect(moving.fx * grade).toBeLessThan(0);
      }
    }
  });
  it("selecting neutral preserves the actual direction of an existing reverse roll", () => {
    const sim = hill("subaru_sti", -1, -0.18);
    sim.input.clutch = 1;
    advance(sim, 2);
    const before = bodySpeed(sim);
    sim.neutral();
    sim.step(STEP);
    expect(bodySpeed(sim)).toBeGreaterThanOrEqual(before);
  });
  it("a released clutch rolls downhill even with reverse selected", () => {
    const sim = hill("subaru_sti", -1, -0.18);
    sim.input.clutch = 1;
    advance(sim, 3);
    expect(bodySpeed(sim)).toBeGreaterThan(10);
  });
  it("rolling resistance opposes motion with either sign of the supplied force", () => {
    for (const gear of [-1, 0, 1]) {
      for (const grade of [-0.18, 0.18]) {
        for (const resist of [-1000, 1000]) {
          const sim = hill("subaru_sti", gear, grade);
          sim.input.clutch = 1;
          advance(sim, 3);
          const before = Math.abs(bodySpeed(sim));
          sim.input.grade = 0;
          sim.input.resist = resist;
          advance(sim, 1);
          expect(Math.abs(bodySpeed(sim))).toBeLessThan(before);
          expect(bodySpeed(sim) * grade).toBeLessThanOrEqual(0);
        }
      }
    }
  });
  it("brakes hold neutral on either slope", () => {
    for (const grade of [-0.18, 0.18]) {
      const sim = hill("subaru_sti", 0, grade);
      sim.input.brake = 1;
      advance(sim, 4);
      expect(Math.abs(bodySpeed(sim))).toBeLessThan(0.1);
    }
  });
  it("reverse power can arrest a downhill roll above the reverse speed limit", () => {
    const sim = hill("subaru_sti", -1, -0.18);
    sim.input.clutch = 1;
    advance(sim, 8);
    expect(bodySpeed(sim)).toBeGreaterThan(25);
    sim.toggleIgnition();
    advance(sim, 1.5);
    sim.input.clutch = 0;
    sim.input.throttle = 1;
    advance(sim, 10);
    expect(bodySpeed(sim)).toBeLessThan(-1);
  });
  it("reverse at idle rolls forward down a hill, and power can reverse uphill", () => {
    const sim = hill("subaru_sti", -1, -0.18, true);
    advance(sim, 2);
    expect(bodySpeed(sim)).toBeGreaterThan(1);
    sim.input.throttle = 1;
    advance(sim, 4);
    expect(bodySpeed(sim)).toBeLessThan(-1);
  });
});
