import { describe, expect, it } from "vitest";
import { Barriers, barrierAt } from "../lib/cruise/barriers";
import { GroundProbe } from "../lib/cruise/ground";
import { chassisOf, stepHandling } from "../lib/cruise/handling";
import { safeSpeedKmh } from "../lib/cruise/autopilot";
import { bendsAhead, laneAssist, type Bend, type LaneCar } from "../lib/cruise/laneAssist";
import { Landscape } from "../lib/cruise/terrain";
import { surfaceY } from "../lib/cruise/road";
import { bridgeAt } from "../lib/cruise/verge";
import { loadConfig } from "./helpers";
import { sceneStub } from "./sceneStub";

function driving(seed: number, s: number, d = 1.9) {
  const land = new Landscape(seed);
  land.road.ensure(s + 1600);
  const p = land.road.at(s);
  return sceneStub({
    land, s, fx: p.x - Math.sin(p.heading) * d, fz: p.z + Math.cos(p.heading) * d,
    yaw: p.heading, probe: new GroundProbe(land),
    world: { barriers: new Barriers(land) }, car: { width: 1.9, length: 4.6 },
    chassis: chassisOf(loadConfig("supra_mk4"), 4.6), airborne: true, y: p.y + 3,
  }).state;
}

describe("road safety", () => {
  it("protects both bridge edges and every drop side continuously across seeds and districts", () => {
    let drops = 0;
    for (const seed of [1, 7, 21, 42, 97]) {
      const land = new Landscape(seed), rails = new Barriers(land);
      for (let s = 0; s <= 36000; s += 2) {
        const p = land.road.at(s);
        const bridge = bridgeAt(p, (x, z) => land.hills(x, z), (x, z) => land.supportHeight(x, z));
        for (const side of [-1, 1] as const) {
          const d = side * (p.halfWidth! + 24);
          if (bridge || surfaceY(p, d) - land.roadsideY(p, d) > 2) {
            expect(rails.has(s, side), `seed ${seed}, s ${s}, side ${side}`).toBe(true);
            drops++;
          }
        }
      }
    }
    expect(drops).toBeGreaterThan(10000);
  }, 60_000);

  it("sweeps fast impacts against either side, including airborne cars and the first movement", () => {
    for (const side of [-1, 1] as const) for (const speed of [20, 80, 140]) {
      const c = driving(7, 7200, side * 3);
      const p = c.land.road.at(c.s);
      const rx = -Math.sin(p.heading), rz = Math.cos(p.heading);
      c.yaw += side * 0.4;
      const hit = c.railCheck(c.fx + rx * side * speed * 0.1, c.fz + rz * side * speed * 0.1, rx * side * speed, rz * side * speed, speed);
      expect(hit).not.toBeNull();
      const f = c.probe.at(hit![0], hit![1]);
      expect(Math.abs(f.d)).toBeLessThan(barrierAt(f.s) - 0.9);
      expect(c.impact!.share).toBeLessThan(0.2);
    }
  });

  it("throws sparks only on the step that runs into the rail", () => {
    const c = driving(7, 7200, barrierAt(7200) - 3);
    let sparks = 0;
    c.puffs.emit = () => { sparks++; };
    Object.assign(c, { airborne: false, atmo: { light: { wet: 0 } } });
    const drive = { speedKmh: 108, throttle: 0, brake: 0, wheelspin: 0, locked: false, steer: 0, ignition: true };
    c.drive(drive, 30, 1 / 60);
    expect(sparks).toBe(0);
    c.yaw += 0.5;
    for (let i = 0; i < 60 && !c.impact; i++) c.drive(drive, 30, 1 / 60);
    expect(c.impact).not.toBeNull();
    expect(sparks).toBeGreaterThan(2);
  });

  it("tracks mountain curves at the advised speed and reads the tighter inside lane ahead", () => {
    for (const seed of [7, 21]) {
      const land = new Landscape(seed), road = land.road, probe = new GroundProbe(land), start = 4600;
      road.ensure(start + 1600);
      const p = road.at(start), lane = 1.9;
      const c: LaneCar = { x: p.x - Math.sin(p.heading) * lane, z: p.z + Math.cos(p.heading) * lane, yaw: p.heading, r: 0, s: start, lane, lastSteerAt: -10, time: 0 };
      const chassis = chassisOf(loadConfig("supra_mk4"), 4.6), motion = { vy: 0, r: 0, delta: 0 }, out: Bend[] = [];
      let maxError = 0;
      for (let frame = 0; frame < 6000; frame++) {
        const bends = bendsAhead(road, c.s, c.lane, 260, false, out);
        const v = safeSpeedKmh(bends, 110) / 3.6;
        const steer = laneAssist(c, road, chassis, 1.9, 0, v, 1 / 60);
        stepHandling(motion, chassis, { vx: v, steer, accel: 0, mu: 1, assisted: true, bank: 0 }, 1 / 60);
        const yaw = c.yaw + motion.r / 60;
        const x = c.x + (Math.cos(yaw) * v - Math.sin(yaw) * motion.vy) / 60;
        const z = c.z + (Math.sin(yaw) * v + Math.cos(yaw) * motion.vy) / 60;
        const f = probe.at(x, z);
        Object.assign(c, { x, z, yaw, r: motion.r, s: f.s, time: c.time + 1 / 60 });
        maxError = Math.max(maxError, Math.abs(f.d - c.lane));
      }
      expect(c.s).toBeGreaterThan(6000);
      expect(maxError).toBeLessThan(0.7);
      const bends = bendsAhead(road, c.s, c.lane, 260, false, out), point = bends[0];
      expect(bendsAhead(road, c.s, c.lane, 260, false, out)).toBe(bends);
      expect(bendsAhead(road, c.s, c.lane, 260, false, out)[0]).toBe(point);
      for (const b of bends) {
        const k = road.curvatureAt(c.s + b.at);
        expect(b.curvature).toBeCloseTo(Math.abs(k / (1 - k * c.lane)), 9);
      }
    }
  }, 60_000);
});
