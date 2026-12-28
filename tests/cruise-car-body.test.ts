import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { autoShift } from "../lib/cruise/autopilot";
import { Barriers, barrierAt } from "../lib/cruise/barriers";
import { CarBody, type Controls } from "../lib/cruise/carBody";
import type { GripConditions } from "../lib/cruise/grip";
import { GroundProbe, type Footing } from "../lib/cruise/ground";
import { chassisOf } from "../lib/cruise/handling";
import { KEEP_BEHIND } from "../lib/cruise/progress";
import { LANE_OFFSET, ROAD_VERSION, rightOf } from "../lib/cruise/road";
import { wheelSpots } from "../lib/cruise/stance";
import { Landscape } from "../lib/cruise/terrain";
import { filterSteering } from "../lib/input/steering";
import { TICKS_PER_S, carOf, driveRig, landOf, runningSim } from "./driveRig";
import { loadConfig } from "./helpers";

const DT = 1 / 60;
const SIZE = { length: 4.5, width: 1.9 };
const START = 2500;
const land = new Landscape(3);
land.road.ensure(6000);
const chassis = chassisOf(loadConfig("supra_mk4"), SIZE.length);

const DRY: GripConditions = { wet: 0, lightWet: 0, winter: false, snowCover: 0 };
const coast = (v: number): Controls => ({ speedKmh: v * 3.6, steer: 0, locked: false, wheelspin: 0 });

const bodyAt = (start: number, probe: Pick<GroundProbe, "at"> = new GroundProbe(land)) =>
  new CarBody(land, probe, new Barriers(land), chassis, SIZE, start);

/** One frame at a steady `v` m/s, as the scene does it: the car's step, then the progress. */
function step(body: CarBody, v: number) {
  if (!body.footing) body.stand(0);
  body.prevV = v;
  const rail = body.step(DT, coast(v), DRY);
  body.followProgress(DT, v, 1);
  return rail;
}

/** A place `across` metres right of the road's centre line at `s`, facing `turned` away from the way it goes. */
function placeAt(s: number, across: number, turned = 0) {
  const p = land.road.at(s);
  const [rx, rz] = rightOf(p.heading);
  return { roadVersion: ROAD_VERSION, x: p.x + rx * across, z: p.z + rz * across, yaw: p.heading + turned, s, lane: across };
}

/** How far across the road the car is, and how squarely it faces along it (1 dead ahead, -1 back). */
function onRoad(body: CarBody) {
  const p = land.road.at(body.s);
  const [rx, rz] = rightOf(p.heading);
  return { across: (body.x - p.x) * rx + (body.z - p.z) * rz, facing: Math.cos(body.yaw - p.heading) };
}

describe("cruise car body", () => {
  it("needs nothing from the renderer", () => {
    expect(readFileSync(path.join(__dirname, "../lib/cruise/carBody.ts"), "utf8")).not.toMatch(/from "(three|.*components\/)/);
  });

  it("sets off in the right-hand lane, facing along the road", () => {
    const body = bodyAt(START);
    expect(body.s).toBe(START);
    expect(onRoad(body).across).toBeCloseTo(LANE_OFFSET, 6);
    expect(onRoad(body).facing).toBeCloseTo(1, 9);
    expect(body.progress.reached).toBe(START);
  });

  it("restores a saved place, standing still, with the road closed as far as it was", () => {
    const body = bodyAt(1500);
    body.motion.vy = 3;
    body.motion.r = 1;
    const saved = { roadVersion: ROAD_VERSION, x: 500, z: -100, yaw: 1.2, s: 4000, lane: -1.4, reached: 4200 };
    body.restore(saved);
    expect(body.placeNow).toEqual(saved);
    expect(body.progress.boundary).toBe(4200 - KEEP_BEHIND);
    expect(body.motion).toMatchObject({ vy: 0, r: 0, delta: 0 });
  });

  it("clears the springs and contact loads on restore, reset or wheel fit", () => {
    const pose = { x: 0, y: 0, z: 0, yaw: 0, tiltP: 0, tiltR: 0, roll: 0, pitch: 0, heave: 0, bumpPitch: 0, bumpRoll: 0, steer: 0, wheels: [{ drop: 0, turned: 0, compression: 0, load: 0 }] };
    const wheels = () => Array.from({ length: 4 }, () => ({ drop: 0, turned: 0, compression: 0, load: 0 }));
    const clear = (body: CarBody) => {
      const { suspension } = body;
      expect(suspension).toMatchObject({ height: 0, vy: 0, pitch: 0, pitchVel: 0, roll: 0, rollVel: 0, ready: false, config: null, bottomed: false });
      expect(body).toMatchObject({ pitch: 0, pitchVel: 0, roll: 0, airborne: false, vy: 0 });
      expect(body.heave).toMatchObject({ value: 0, velocity: 0 });
      expect(body.contacts.supportedWeight).toBe(0);
      expect([...body.contacts.load]).toEqual([0, 0, 0, 0]);
      expect([...body.contacts.compression]).toEqual([0, 0, 0, 0]);
    };
    const loaded = (body: CarBody) => {
      body.stand(0);
      for (let i = 0; i < 30; i++) body.stand(DT, -5, 0);
      body.writePose({ ...pose, wheels: wheels() });
      expect(body.suspension.ready).toBe(true);
      expect(Math.abs(body.pitch)).toBeGreaterThan(0.001);
      expect(body.contacts.supportedWeight).toBeGreaterThan(0);
    };

    const withWheels = () => {
      const body = bodyAt(START);
      const model = carOf(loadConfig("supra_mk4"));
      body.fitWheels(wheelSpots(model.wheels, model.length));
      return body;
    };

    const restored = withWheels();
    loaded(restored);
    restored.restore({ roadVersion: ROAD_VERSION, x: 500, z: -100, yaw: 1.2, s: 4000, lane: -1.4, reached: 4200 });
    clear(restored);

    const putBack = withWheels();
    loaded(putBack);
    putBack.putOnRoad(START + 100, LANE_OFFSET);
    clear(putBack);

    const reset = withWheels();
    loaded(reset);
    reset.resetToRoad();
    clear(reset);

    const fitted = withWheels();
    loaded(fitted);
    const out = { ...pose, wheels: wheels() };
    fitted.writePose(out);
    expect(out.wheels.some((w) => w.compression !== 0 || w.load !== 0)).toBe(true);
    const turned = out.wheels.map((w) => w.turned);
    fitted.fitWheels(fitted.wheelSpots, false);
    clear(fitted);
    fitted.writePose(out);
    expect(out.wheels.map((w) => w.turned)).toEqual(turned);
    expect(out.wheels.every((w) => w.compression === 0 && w.load === 0)).toBe(true);
  });

  it("restores a place saved on an older road by its distance and lane", () => {
    const body = bodyAt(1500);
    body.restore({ x: -900, z: -900, yaw: 2, s: 4000, lane: 1.5 });
    expect(body.s).toBe(4000);
    expect(onRoad(body).across).toBeCloseTo(1.5, 6);
    expect(onRoad(body).facing).toBeCloseTo(1, 9);
  });

  it("returns to the road in the right lane, pointing the way it goes", () => {
    const body = bodyAt(START);
    body.restore(placeAt(START, -30, 2.5));
    body.resetToRoad();
    expect(Math.abs(body.s - START)).toBeLessThan(10);
    expect(body.lane).toBe(LANE_OFFSET);
    expect(onRoad(body).across).toBeCloseTo(LANE_OFFSET, 6);
    expect(onRoad(body).facing).toBeCloseTo(1, 9);
  });

  it("never returns into the closed part of the road", () => {
    const body = bodyAt(START);
    body.progress.advance(START + 1000);
    body.resetToRoad();
    expect(body.s).toBe(START + 1000 - KEEP_BEHIND + 60);
  });

  it("stops at deep water and carries on through the shallows", () => {
    /** Drives straight at water that starts 20 m ahead: how far the car gets in 3 s. */
    const shore = (depth: number) => {
      const from = bodyAt(START);
      const c = Math.cos(from.yaw), sn = Math.sin(from.yaw);
      const along = (x: number, z: number) => (x - from.x) * c + (z - from.z) * sn;
      const at = (x: number, z: number, out = {} as Footing): Footing =>
        Object.assign(out, { y: 0, road: false, s: NaN, d: NaN, dry: 0, depth: along(x, z) > 20 ? depth : 0 });
      const body = bodyAt(START, { at });
      for (let i = 0; i < 180; i++) step(body, 15);
      return { body, gone: along(body.x, body.z) };
    };
    const deep = shore(2);
    expect(deep.body.blocked).toBe(true);
    // the nose is at the edge, to within one step
    const nose = deep.gone + SIZE.length / 2;
    expect(nose).toBeLessThanOrEqual(20);
    expect(nose).toBeGreaterThan(20 - 15 * DT - 0.01);
    const shallow = shore(0.4);
    expect(shallow.body.blocked).toBe(false);
    expect(shallow.gone).toBeGreaterThan(40);
  });

  it("is held at the closed road, slowed but not knocked", () => {
    const body = bodyAt(START);
    body.restore({ ...placeAt(START - KEEP_BEHIND + 60, 1, Math.PI), reached: START });
    let held = 0;
    for (let i = 0; i < 300; i++) {
      step(body, 15);
      const hit = body.takeImpact();
      if (!hit) continue;
      expect(hit).toEqual({ share: 0.6, strength: 0 });
      held++;
    }
    expect(held).toBeGreaterThan(60);
    expect(body.s).toBeGreaterThan(body.progress.boundary + 24);
    expect(body.s).toBeLessThan(body.progress.boundary + 27);
    expect(body.warning).toBe("closed");
    expect(body.progress.reached).toBe(START);
  });

  it("reports the wrong way after a second of it, and stops once it is back on its way", () => {
    const body = bodyAt(START);
    const back = (frames: number) => {
      for (let i = 0; i < frames; i++) {
        body.yaw = land.road.at(body.s).heading + Math.PI;
        step(body, 10);
      }
    };
    back(60);
    expect(body.warning).toBeNull();
    back(30);
    expect(body.warning).toBe("wrong-way");
    body.resetToRoad();
    for (let i = 0; i < 60; i++) step(body, 10);
    expect(body.warning).toBeNull();
  });

  it("carries the closed line forward as it gets further than ever", () => {
    const body = bodyAt(START);
    for (let i = 0; i < 120; i++) step(body, 20);
    expect(body.s).toBeGreaterThan(START + 35);
    expect(body.progress.reached).toBeCloseTo(body.s, 9);
  });

  it("reports the rail it runs into, stays inside it and hands the knock over once", () => {
    const body = bodyAt(START);
    body.yaw += 0.5;
    let rail: ReturnType<typeof step> = null;
    for (let i = 0; i < 120 && !rail; i++) rail = step(body, 25);
    expect(rail!.sparks).toBeGreaterThan(2);
    expect(Math.abs(onRoad(body).across)).toBeLessThan(barrierAt(body.s) - SIZE.width / 2);
    expect(body.jolt).toBeGreaterThan(0);
    const hit = body.takeImpact()!;
    expect(hit.share).toBeLessThan(1);
    expect(hit.strength).toBeGreaterThan(1.5);
    expect(body.takeImpact()).toBeNull();
  });

  it("keeps its lane when the autopilot takes over on the road", () => {
    const body = bodyAt(START);
    body.restore(placeAt(START, -1.5));
    body.lane = LANE_OFFSET;
    expect(body.syncAutoSteer(true, true)).toBe(false);
    expect(body.lane).toBeCloseTo(-1.5, 3);
  });

  it("goes back on the road when the autopilot takes over out in the fields, and says so", () => {
    const body = bodyAt(START);
    body.restore(placeAt(START, 40));
    expect(body.syncAutoSteer(true, true)).toBe(true);
    expect(onRoad(body).across).toBeCloseTo(LANE_OFFSET, 6);
  });

  it("reads the bends ahead only from the road", () => {
    const body = bodyAt(START);
    body.findFooting();
    expect(body.bendAhead(100)).toHaveLength(51);
    body.restore(placeAt(START, 40));
    body.findFooting();
    expect(body.bendAhead(100)).toHaveLength(0);
  });

  it("leaves the closed line where it was until it is told to follow", () => {
    const body = bodyAt(START);
    body.stand(0);
    for (let i = 0; i < 60; i++) body.step(DT, coast(20), DRY);
    expect(body.s).toBeGreaterThan(START + 15);
    expect(body.progress.reached).toBe(START);
    body.followProgress(DT, 20, 1);
    expect(body.progress.reached).toBe(body.s);
  });

  it("reads its grip in the weather it was last given", () => {
    const body = bodyAt(START);
    body.stand(0);
    body.step(DT, coast(0), DRY);
    const { traction, brakeGrip } = body;
    expect(body.gripInfo.name).toBe("Tarmac");
    body.conditions = { ...DRY, winter: true };
    expect(body.gripInfo.name).toBe("Packed snow / ice");
    expect(body.traction).toBeLessThan(traction);
    expect(body.brakeGrip).toBeLessThan(brakeGrip);
  });

  it("gives the world the closed line as it stood before the frame", () => {
    const { state, sim, run } = driveRig({ car: "supra_mk4", seed: 3, startS: 2380, hz: 60, kmh: 90 });
    const seen: number[] = [];
    state.world.update = () => { seen.push(state.progress.reached); };
    const after = [state.progress.reached];
    run(3, () => ({ throttle: 0.3 }), () => { after.push(state.progress.reached); });
    expect(sim.state.speedKmh).toBeGreaterThan(80);
    expect(seen).toEqual(after.slice(0, -1));
    expect(after[after.length - 1]).toBeGreaterThan(after[0] + 5);
  });
});

/** The recorded drives (see cruise-drive-golden), driven again by the body alone. */
describe("cruise car body without a scene", () => {
  const FILE = path.join(__dirname, "fixtures", "drive-golden.json");
  const recorded: { fields: string[]; drives: Record<string, { moments: number[][] }> } = JSON.parse(readFileSync(FILE, "utf8"));
  /** How closely each recorded value must match, as in the recording's own test. */
  const TOLERANCE: Record<string, number> = { x: 1e-3, z: 1e-3, height: 1e-3, s: 1e-3, kmh: 1e-4, yaw: 1e-5, tiltP: 1e-5, tiltR: 1e-5, pitch: 1e-5, roll: 1e-5, slide: 1e-5 };

  interface Script {
    seed: number;
    startS: number;
    kmh?: number;
    turned?: number;
    /** For each car, the ticks (1/6 s) its recorded moments fall on, and the lock it holds. */
    cars: Record<string, { at: number[]; steer?: number }>;
    throttle: (kmh: number) => number;
  }
  const SCRIPTS: Record<string, Script> = {
    launch: {
      seed: 3, startS: 2380, throttle: () => 1,
      cars: { supra_mk4: { at: [6, 12, 42] }, boxer4_rally: { at: [6, 12, 30] }, panigale_v4: { at: [6, 12, 27] } },
    },
    bend: {
      seed: 8, startS: 14580, kmh: 80, throttle: (kmh) => Math.max(0, Math.min(1, 0.25 + (80 - kmh) * 0.08)),
      cars: { supra_mk4: { at: [6, 15, 30], steer: -0.18 }, ferrari_f2004: { at: [6, 15, 30], steer: -0.15 }, panigale_v4: { at: [6, 15, 30], steer: -0.105 } },
    },
    rail: {
      seed: 3, startS: 2380, turned: 0.15, kmh: 90, throttle: () => 0.2,
      cars: { supra_mk4: { at: [6, 9, 18] }, ferrari_f2004: { at: [6, 9, 18] } },
    },
  };

  /** Drives a car with nothing but its simulation and its body, in the cruise screen's order. */
  function drive({ seed, startS, kmh = 0, turned = 0, throttle, cars }: Script, id: string, hz: number) {
    const cfg = loadConfig(id);
    const world = landOf(seed);
    const model = carOf(cfg);
    const body = new CarBody(world, new GroundProbe(world), new Barriers(world), chassisOf(cfg, model.length), { length: model.length, width: model.width }, startS);
    body.fitWheels(wheelSpots(model.wheels, model.length));
    body.yaw += turned;
    body.stand(0);
    body.prevV = kmh / 3.6;
    const sim = runningSim(cfg, seed, kmh);
    const { at, steer = 0 } = cars[id];
    const dt = 1 / hz;
    const perTick = hz / TICKS_PER_S;
    const moments: number[][] = [];
    let time = 10, lastShift = 0, wheel = 0, knocks = 0;
    for (let tick = 0; tick < at[at.length - 1]; tick++) {
      // (the pedal is moved once a tick, whatever the frame rate)
      const pedal = throttle(sim.state.speedKmh);
      for (let i = 0; i < perTick; i++) {
        time += dt;
        sim.input.throttle = pedal;
        lastShift = autoShift(sim, cfg, pedal, time, lastShift, body.lateralAccel);
        const aids = body.aids = body.chassis.aids;
        sim.input.tc = aids.tc;
        sim.input.abs = aids.abs;
        sim.input.grade = body.grade;
        sim.input.traction = body.traction;
        sim.input.brakeGrip = body.brakeGrip;
        sim.canStall = false;
        // (the verge before the rail drags at the wheels; there is no water on these drives)
        const under = body.surface;
        const soft = under.airborne ? 0 : under.blocked ? 1.2 : under.drag;
        sim.input.resist = soft * 9.81 * (sim.model?.massKg ?? cfg.dynamics.massKg) * Math.min(1, sim.state.speedKmh / 15) + body.scrub;
        if (body.escActive) sim.input.throttle *= 0.4;
        sim.advance(dt);
        wheel = filterSteering(wheel, steer, sim.state.speedKmh / 3.6, dt);
        const { speedKmh, wheelspin = 0, locked, shiftImpulse } = sim.state;
        body.step(dt, { speedKmh, reverse: false, steer: wheel, locked: Boolean(locked), wheelspin, shiftImpulse }, DRY);
        body.followProgress(dt, speedKmh / 3.6, 1);
        const hit = body.takeImpact();
        if (hit) {
          sim.bump(hit.share);
          knocks++;
        }
      }
      if (at.includes(tick + 1)) {
        moments.push([body.x, body.z, body.y + body.roadShake, body.s, body.yaw, sim.state.speedKmh, body.tiltP, body.tiltR, body.pitch, body.roll, body.slide]);
      }
    }
    return { moments, knocks };
  }

  for (const [name, script] of Object.entries(SCRIPTS)) {
    for (const car of Object.keys(script.cars)) {
      it(`${name}: ${car} drives as recorded`, () => {
        for (const hz of [60, 90, 144]) {
          const key = `${car} ${name} ${hz}`;
          const want = recorded.drives[key].moments;
          const { moments, knocks } = drive(script, car, hz);
          expect(knocks > 0, `${key} knocks`).toBe(name === "rail");
          // (only the last moment is written down above 60 Hz)
          const got = moments.slice(-want.length);
          expect(want).toHaveLength(hz === 60 ? 3 : 1);
          const wrong = want.flatMap((moment, n) => recorded.fields.flatMap((field, i) =>
            Math.abs(got[n][i] - moment[i]) <= TOLERANCE[field] ? [] : [`${key} moment ${n + 1} ${field}: ${got[n][i]}, recorded ${moment[i]}`]));
          expect(wrong).toEqual([]);
        }
      }, 60_000);
    }
  }
});
