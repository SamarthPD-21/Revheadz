import { describe, expect, it } from "vitest";
import { autoShift } from "../lib/cruise/autopilot";
import { roadModel } from "../lib/cruise/specs";
import { Gearbox } from "../lib/sim/Gearbox";
import { Simulation, STEP } from "../lib/sim/Simulation";
import { vehicles } from "../lib/vehicles";
import { run } from "./helpers";

describe.each([true, false])("road model: %s", (road) => {
  it.each(vehicles)("$id holds top speed with the drivetrain coupled", (cfg) => {
    const sim = new Simulation(cfg, () => 0.5);
    if (road) sim.model = roadModel(cfg);
    const box = new Gearbox(cfg.gearbox);
    sim.toggleIgnition();
    run(sim, 1.2);
    sim.input.throttle = 1;
    let last = -9;
    let low = Infinity;
    let high = 0;
    let surge = 0;
    let previous = 0;
    for (let i = 0; i < 120 * 480; i++) {
      if (i < 120 * 140) last = autoShift(sim, cfg, 1, i * STEP, last);
      else if (!sim.state.shifting && sim.state.gear < cfg.gearbox.ratios.length) sim.shiftUp();
      sim.step(STEP);
      if (i > 120 * 460) {
        low = Math.min(low, sim.state.speedKmh);
        high = Math.max(high, sim.state.speedKmh);
        surge = Math.max(surge, Math.abs(sim.state.speedKmh - previous));
        expect(sim.state.shifting).toBe(false);
        if (sim.state.rpm > cfg.engine.limiterRpm - 300) expect(sim.state.rpm).toBeCloseTo(box.rpmFromSpeed(sim.state.speedKmh, sim.state.gear), 4);
      }
      previous = sim.state.speedKmh;
    }
    expect(sim.state.gear).toBe(cfg.gearbox.ratios.length);
    expect(high - low).toBeLessThan(1);
    expect(surge).toBeLessThan(0.1);
    expect(high).toBeLessThanOrEqual(box.speedFromRpm(cfg.engine.limiterRpm, sim.state.gear) + 0.1);
  });

  it.each(vehicles)("$id stutters lightly when held against the first-gear limiter", (cfg) => {
    const sim = new Simulation(cfg, () => 0.5);
    if (road) sim.model = roadModel(cfg);
    sim.toggleIgnition();
    run(sim, 1.2);
    sim.shiftUp();
    sim.input.throttle = 1;
    run(sim, 30);
    let low = Infinity;
    let high = 0;
    let boostLow = 1;
    let boostHigh = 0;
    const box = new Gearbox(cfg.gearbox);
    for (let i = 0; i < 120 * 10; i++) {
      sim.step(STEP);
      low = Math.min(low, sim.state.speedKmh);
      high = Math.max(high, sim.state.speedKmh);
      boostLow = Math.min(boostLow, sim.state.boost);
      boostHigh = Math.max(boostHigh, sim.state.boost);
      expect(sim.state.rpm).toBeCloseTo(box.rpmFromSpeed(sim.state.speedKmh, 1), 4);
    }
    expect(sim.state.rpm).toBeGreaterThan(cfg.engine.limiterRpm - 300);
    expect(high - low).toBeLessThan(1);
    expect(boostHigh - boostLow).toBeLessThan(0.01);
  });

});
