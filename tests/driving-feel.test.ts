import { describe, expect, it } from "vitest";
import { Simulation, STEP } from "../lib/sim/Simulation";
import { Gearbox } from "../lib/sim/Gearbox";
import { roadModel } from "../lib/cruise/specs";
import { autoShift } from "../lib/cruise/autopilot";
import { instrumentSweep, revBarFlash } from "../lib/cruise/instruments";
import { chassisOf, stepHandling, type Motion } from "../lib/cruise/handling";
import { filterSteering } from "../lib/input/steering";
import { loadConfig, run, seeded } from "./helpers";

function road(id = "supra_mk4") {
  const cfg = loadConfig(id);
  const sim = new Simulation(cfg, seeded());
  sim.model = roadModel(cfg);
  return { sim, cfg };
}

function start(sim: Simulation) {
  sim.toggleIgnition();
  let elapsed = 0;
  while (sim.state.ignition === "cranking" && elapsed < 2) {
    sim.step(STEP);
    elapsed += STEP;
  }
  return elapsed;
}

function moving(id = "supra_mk4") {
  const result = road(id);
  start(result.sim);
  result.sim.shiftUp();
  result.sim.input.throttle = 0.8;
  run(result.sim, 4);
  return result;
}

describe("road driving feel", () => {
  it("cold starts crank longer, catch above idle, settle and restart warm", () => {
    for (const id of ["supra_mk4", "porsche_gt3rs", "muscle_v8", "gp_racer"]) {
      const { sim, cfg } = road(id);
      const cold = start(sim);
      expect(cold).toBeGreaterThanOrEqual(0.6);
      expect(cold).toBeLessThanOrEqual(1.2);
      expect(sim.state.rpm).toBeGreaterThan(cfg.engine.idleRpm + Math.min(800, cfg.engine.idleRpm * 0.65) * 0.8);
      run(sim, 5);
      expect(Math.abs(sim.state.rpm - cfg.engine.idleRpm)).toBeLessThan(cfg.engine.idleRpm * 0.01);
      run(sim, 45);
      sim.toggleIgnition();
      run(sim, 1);
      expect(sim.state.rpm).toBe(0);
      const warm = start(sim);
      expect(warm).toBeGreaterThanOrEqual(0.6);
      expect(warm).toBeLessThan(cold - 0.2);
    }
  });

  it("sweeps powered instruments during cranking and flashes the rev bar near redline", () => {
    const { sim } = road();
    sim.toggleIgnition();
    expect(instrumentSweep(sim.state)).toBe(0);
    run(sim, 0.45);
    expect(instrumentSweep(sim.state)).toBeGreaterThan(0.95);
    run(sim, 0.5);
    expect(instrumentSweep(sim.state)).toBeLessThan(0.2);
    run(sim, 0.2);
    expect(instrumentSweep(sim.state)).toBe(0);
    expect(revBarFlash(7900, 8000, false, Math.PI / 60)).toBe(true);
    expect(revBarFlash(7900, 8000, false, Math.PI / 20)).toBe(false);
    expect(revBarFlash(5000, 8000, false, Math.PI / 60)).toBe(false);
  });

  it("DCT handovers finish within 80–150 ms and loaded shifts give a small settling pulse", () => {
    const { sim } = moving("porsche_gt3rs");
    sim.shiftUp();
    let elapsed = 0;
    while (sim.state.shifting && elapsed < 1) {
      sim.step(STEP);
      elapsed += STEP;
    }
    expect(elapsed).toBeGreaterThanOrEqual(0.08);
    expect(elapsed).toBeLessThanOrEqual(0.15);
    expect(sim.state.shiftImpulse).toBeGreaterThan(0.1);
    expect(sim.state.shiftImpulse).toBeLessThan(0.4);
    run(sim, 0.4);
    expect(sim.state.shiftImpulse).toBeLessThan(0.001);
  });


  it.each([80, 150])("DCT timing includes both phases at %i ms", (milliseconds) => {
    const cfg = loadConfig("porsche_gt3rs");
    cfg.gearbox.shiftTimeMs = milliseconds;
    const sim = new Simulation(cfg, seeded());
    sim.model = roadModel(cfg);
    start(sim);
    sim.shiftUp();
    let elapsed = 0;
    while (sim.state.shifting && elapsed < 1) {
      sim.step(STEP);
      elapsed += STEP;
    }
    expect(elapsed).toBeGreaterThanOrEqual(milliseconds / 1000 - 1e-9);
    expect(elapsed).toBeLessThan(milliseconds / 1000 + STEP);
  });

  it("a disengaged manual clutch lets the engine rev without accelerating the car", () => {
    const { sim, cfg } = road();
    start(sim);
    sim.shiftUp();
    run(sim, 1);
    sim.input.clutch = 1;
    sim.input.throttle = 1;
    run(sim, 1);
    expect(sim.state.rpm).toBeGreaterThan(cfg.engine.redlineRpm * 0.6);
    expect(sim.state.speedKmh).toBe(0);
    sim.input.clutch = 0;
    run(sim, 1);
    expect(sim.state.speedKmh).toBeGreaterThan(5);
  });

  it("manual downshifts blip towards the lower gear without over-revving", () => {
    const { sim, cfg } = moving();
    sim.shiftUp();
    run(sim, 2);
    sim.input.throttle = 0;
    sim.input.brake = 0.5;
    run(sim, 1);
    sim.input.brake = 0;
    const before = sim.state.rpm;
    sim.shiftDown();
    let peak = 0;
    for (let i = 0; i < 90; i++) {
      sim.step(STEP);
      peak = Math.max(peak, sim.state.rpm);
    }
    expect(peak).toBeGreaterThan(before * 1.15);
    expect(peak).toBeLessThanOrEqual(cfg.engine.limiterRpm);
  });

  it("holds gears in bends, changes down on braking, and leaves room after an uphill upshift", () => {
    const { sim, cfg } = road();
    start(sim);
    const box = new Gearbox(cfg.gearbox);
    sim.state.gear = 3;
    sim.state.rpm = cfg.engine.redlineRpm * 0.62;
    sim.state.speedKmh = box.speedFromRpm(sim.state.rpm, 3);
    expect(autoShift(sim, cfg, 0.2, 3, 0, 3)).toBe(0);
    sim.input.brake = 0.5;
    sim.state.rpm = cfg.engine.redlineRpm * 0.35;
    sim.state.speedKmh = box.speedFromRpm(sim.state.rpm, 3);
    expect(autoShift(sim, cfg, 0, 3, 0)).toBe(3);
    expect(sim.state.gear).toBe(2);
    expect(autoShift(sim, cfg, 1, 3.8, 3)).toBe(3);
    const next = road();
    start(next.sim);
    next.sim.state.gear = 2;
    next.sim.state.rpm = cfg.engine.redlineRpm * 0.58;
    next.sim.input.grade = 0.12;
    expect(autoShift(next.sim, cfg, 0.45, 3, 0)).toBe(0);
  });

  it("an open clutch prevents a manual stall when braking to a stop", () => {
    const { sim } = road();
    start(sim);
    sim.canStall = true;
    sim.shiftUp();
    run(sim, 1);
    sim.input.clutch = 1;
    sim.input.brake = 1;
    run(sim, 2);
    expect(sim.state.ignition).toBe("running");
    sim.input.clutch = 0;
    run(sim, 0.3);
    expect(sim.state.ignition).toBe("running");
    run(sim, 0.7);
    expect(sim.state.ignition).toBe("off");
  });

  it("small neutral-stick noise lets the tyres centre the steering", () => {
    const chassis = chassisOf(loadConfig("supra_mk4"), 4.6);
    const motion: Motion = { vy: 0, r: 0, delta: 0.02 };
    stepHandling(motion, chassis, { vx: 30, steer: 0.005, accel: 0, mu: 1 }, 1 / 60);
    expect(motion.delta).toBe(0);
    expect(motion.r).toBe(0);
  });

  it("steering accepts small corrections quickly and self-centres at speed", () => {
    expect(filterSteering(0, 0.1, 30, 1 / 60)).toBeGreaterThan(0.04);
    expect(filterSteering(0.1, 0, 30, 1 / 60)).toBe(0);
    expect(filterSteering(0, 1, -30, 1 / 60)).toBe(filterSteering(0, 1, 30, 1 / 60));
  });
});
