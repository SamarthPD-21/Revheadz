import { dirt, grass } from "../lib/cruise/surfaceContact";
import { describe, expect, it } from "vitest";
import { brakeLimit, chassisOf, looseResistance, stepHandling, surfaceGrip, tractionLimit, type Chassis, type Motion } from "../lib/cruise/handling";
import { bumpContact, cameraSway, roughHeight, stepSpring } from "../lib/cruise/suspension";
import { looseTyreGain } from "../components/cruise/ambience";
import { roadModel } from "../lib/cruise/specs";
import { Simulation, STEP } from "../lib/sim/Simulation";
import { vehicles } from "../lib/vehicles";

const ids = ["subaru_sti", "ferrari_f40", "ferrari_f2004"];
const cfgOf = (id: string) => vehicles.find((v) => v.id === id)!;
const chassis = (id: string) => chassisOf(cfgOf(id), 4.5);

function corner(c: Chassis, loose: boolean, accel = 1.5) {
  const m: Motion = { vy: 0, r: 0, delta: 0 };
  const vx = 60 / 3.6;
  let maxG = 0;
  let angle = 0;
  for (let i = 0; i < 6 / STEP; i++) {
    const beforeVy = m.vy;
    stepHandling(m, c, { vx, steer: 0.7, accel, mu: surfaceGrip(c, loose ? 0.55 : 1, loose), loose, aids: { abs: true, tc: false, esc: false } }, STEP);
    maxG = Math.max(maxG, Math.abs((m.vy - beforeVy) / STEP + vx * m.r) / 9.81);
    if (i > 3 / STEP) angle = Math.max(angle, Math.abs(Math.atan2(m.vy, vx)) * 180 / Math.PI);
  }
  return { maxG, angle, m };
}

function stop(id: string, loose: boolean) {
  const cfg = cfgOf(id);
  const c = chassis(id);
  const sim = new Simulation(cfg, () => 0.5);
  sim.model = roadModel(cfg);
  sim.input.grade = -0.5;
  for (let i = 0; i < 30 / STEP && sim.state.speedKmh < 100; i++) sim.step(STEP);
  sim.input.grade = 0;
  sim.input.brake = 1;
  let distance = 0;
  for (let i = 0; i < 30 / STEP && sim.state.speedKmh > 0; i++) {
    const before = sim.state.speedKmh / 3.6;
    sim.input.brakeGrip = brakeLimit(c, surfaceGrip(c, loose ? 0.55 : 1, loose), before);
    sim.input.resist = loose ? looseResistance(c.massKg, dirt.drag, before * 3.6) : 0;
    sim.step(STEP);
    distance += (before + sim.state.speedKmh / 3.6) * 0.5 * STEP;
  }
  expect(sim.state.speedKmh).toBe(0);
  return distance;
}

describe("loose ground", () => {
  it("has lower, rating-dependent grip and favours the rally car over slicks", () => {
    for (const id of ids) {
      const c = chassis(id);
      expect(surfaceGrip(c, 0.55, true)).toBeLessThan(surfaceGrip(c, 1, false));
      expect(surfaceGrip({ ...c, offRoad: c.offRoad + 0.2 }, 0.55, true)).toBeGreaterThan(surfaceGrip(c, 0.55, true));
    }
    expect(surfaceGrip(chassis(ids[0]), 0.55, true)).toBeGreaterThan(surfaceGrip(chassis(ids[2]), 0.55, true) * 1.8);
    const rally = chassis(ids[0]);
    const mu = surfaceGrip(rally, 0.55, true);
    expect(tractionLimit(rally, mu, 2, 0, 15)).toBeGreaterThan(tractionLimit({ ...rally, rearDrive: 1 }, mu, 2, 0, 15));
  });
  it.each(ids)("%s: longer dirt stops, lower lateral g and greater slip", (id) => {
    const c = chassis(id);
    const road = corner(c, false);
    const dirt = corner(c, true);
    const roadStop = stop(id, false);
    const dirtStop = stop(id, true);
    expect(dirtStop).toBeGreaterThan(roadStop * 1.2);
    expect(dirt.maxG).toBeLessThan(road.maxG);
    expect(dirt.angle).toBeGreaterThan(road.angle);
    expect(dirt.angle).toBeLessThan(35);
    console.log(JSON.stringify({ id, road: { stopM: roadStop, maxG: road.maxG, slipDeg: road.angle }, dirt: { stopM: dirtStop, maxG: dirt.maxG, slipDeg: dirt.angle } }));
  });
  it("loose ground scrubs speed and produces more wheelspin under power", () => {
    const c = chassis("ferrari_f40");
    expect(looseResistance(c.massKg, dirt.drag, 16)).toBeGreaterThan(looseResistance(c.massKg, grass.drag, 16));
    expect(looseResistance(c.massKg, dirt.drag, 0)).toBe(0);
    const spin = (loose: boolean) => {
      const cfg = cfgOf("ferrari_f40");
      const sim = new Simulation(cfg, () => 0.5);
      sim.model = roadModel(cfg);
      sim.toggleIgnition();
      for (let i = 0; i < 180; i++) sim.step(STEP);
      sim.shiftUp();
      sim.input.throttle = 1;
      sim.input.tc = false;
      let peak = 0;
      for (let i = 0; i < 2 / STEP; i++) {
        sim.input.traction = tractionLimit(c, surfaceGrip(c, loose ? 0.55 : 1, loose), 2, 0, sim.state.speedKmh / 3.6);
        sim.step(STEP);
        peak = Math.max(peak, sim.state.wheelspin ?? 0);
      }
      return peak;
    };
    expect(spin(true)).toBeGreaterThan(spin(false));
  });
  it("power moves the rear out progressively and the slide settles after lifting", () => {
    const c = chassis("ferrari_f40");
    const coast = corner(c, true, 0);
    const power = corner(c, true, 3);
    expect(power.angle).toBeGreaterThan(coast.angle * 1.2);
    const m = power.m;
    for (let i = 0; i < 5 / STEP; i++) stepHandling(m, c, { vx: 16, steer: 0, accel: 0, mu: surfaceGrip(c, 0.55, true), loose: true }, STEP);
    expect(Math.abs(m.vy)).toBeLessThan(0.5);
    expect(Math.abs(m.r)).toBeLessThan(0.03);
  });
});

describe("terrain comfort", () => {
  it("samples stronger dirt bumps at different axles, bounded and damped across frame rates", () => {
    for (const dt of [1 / 30, 1 / 60, 1 / 144, 0.1]) {
      const s = { value: 0, velocity: 0 };
      let dirt = 0;
      let meadow = 0;
      let axleDifference = 0;
      for (let t = 0; t < 10; t += dt) {
        const x = t * 14;
        const h = roughHeight(x, 20, 1);
        dirt = Math.max(dirt, Math.abs(h));
        meadow = Math.max(meadow, Math.abs(roughHeight(x, 20, 0)));
        axleDifference = Math.max(axleDifference, Math.abs(h - roughHeight(x - 2.6, 20, 1)));
        stepSpring(s, h, dt, 0.075);
        expect(Math.abs(s.value)).toBeLessThanOrEqual(0.075);
        expect(bumpContact(s.velocity, 14)).toBeGreaterThanOrEqual(0.88);
      }
      expect(dirt).toBeGreaterThan(meadow * 2);
      expect(axleDifference).toBeGreaterThan(0.04);
      for (let t = 0; t < 3; t += dt) stepSpring(s, 0, dt, 0.075);
      expect(Math.abs(s.value)).toBeLessThan(0.00001);
      expect(Math.abs(s.velocity)).toBeLessThan(0.0001);
    }
  });
  it("camera motion is capped, slow, and fades to zero at rest", () => {
    for (const speed of [0, 12, 17, 30, 100]) {
      for (let t = 0; t < 10; t += 0.02) {
        const sway = cameraSway(t, speed, true);
        const next = cameraSway(t + 0.02, speed, true);
        expect(Math.abs(sway[0])).toBeLessThanOrEqual(0.0009);
        expect(Math.abs(sway[1])).toBeLessThanOrEqual(0.00054);
        expect(Math.abs(sway[0] - next[0])).toBeLessThan(0.00008);
        if (!speed) expect(Math.abs(sway[0])).toBe(0);
      }
    }
  });
  it("loose tyre noise fades at low speed and stays quiet at meadow speeds", () => {
    expect(looseTyreGain(0)).toBe(0);
    expect(looseTyreGain(5)).toBeLessThan(0.002);
    expect(looseTyreGain(60)).toBeLessThan(0.05);
    expect(looseTyreGain(300)).toBeLessThanOrEqual(0.065);
  });
});
