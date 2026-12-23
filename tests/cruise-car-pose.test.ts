import { Euler, Group, MathUtils, Quaternion, Vector3 } from "three";
import { describe, expect, it } from "vitest";
import type { CarModel } from "../components/cruise/carModel";
import type { Drive } from "../components/cruise/scene";
import type { Controls as BodyControls } from "../lib/cruise/carBody";
import { createPose } from "../lib/cruise/carPose";
import { chassisOf } from "../lib/cruise/handling";
import { axleSpan, wheelSpots, type WheelSpot } from "../lib/cruise/stance";
import { TICKS_PER_S, carOf, driveRig, type Controls, type DriveRig, type RigOptions } from "./driveRig";
import { loadConfig } from "./helpers";
import { sceneStub } from "./sceneStub";

const DRY = { wet: 0, lightWet: 0, winter: false, snowCover: 0 };
const HZ = 60;
const FORMULA = "ferrari_f2004";
const BIKE = "panigale_v4";
/** Road car, formula car and bike: each has its own wheel travel or way of leaning. */
const CARS = ["muscle_v8", FORMULA, BIKE] as const;

const damp = (current: number, target: number, rate: number, dt: number) => current + (target - current) * (1 - Math.exp(-rate * dt));

/** A second model of the car, posed straight from the physics values as the scene used to do it. */
function formerly(id: string, rig: DriveRig) {
  const car = carOf(loadConfig(id));
  const root = new Group();
  car.root.position.x = -car.length / 2;
  root.add(car.root);
  const formula = id === FORMULA;
  function pose(dt: number, drive?: Drive) {
    const body = rig.state.body;
    const { wheelSpots: spots, contacts, y, tiltP, tiltR, roll, prevV: v } = body;
    const bike = body.chassis.bike;
    const sP = Math.sin(tiltP);
    const sR = Math.sin(tiltR) * Math.cos(tiltP);
    car.body.position.y = body.heave.value;
    root.position.set(body.x, y, body.z);
    root.rotation.set(tiltR + (bike ? roll : 0), -body.yaw, tiltP, "YZX");
    const bodyRoll = bike ? 0 : roll;
    car.body.rotation.set(bodyRoll + body.bumpRoll.value, 0, body.pitch + body.bumpPitch.value);
    const pivot = new Vector3(car.length / 2, car.wheelbaseMid + 0.12, 0);
    const turned = pivot.clone().applyEuler(car.body.rotation);
    car.body.position.x = pivot.x - turned.x;
    car.body.position.y += pivot.y - turned.y;
    car.body.position.z = pivot.z - turned.z;
    const steering = Math.tan(body.motion.delta);
    const wheelbase = axleSpan(spots, body.chassis.wheelbase);
    const travel = bike || formula ? 0.05 : 0.095;
    for (let i = 0; i < car.wheels.length; i++) {
      const { node, rotor, r, restY, front: steers } = car.wheels[i];
      const spot = spots[i];
      const groundGap = y + spot.x * sP - spot.z * sR - contacts.height[i];
      const drop = body.airborne ? -travel * 0.65 : MathUtils.clamp(-groundGap, -travel, 0);
      const targetY = restY + drop;
      node.position.y = dt ? Math.max(targetY, damp(node.position.y, targetY, 24, dt)) : targetY;
      const turn = steers ? Math.atan2(steering, 1 - spot.z * steering / wheelbase) : 0;
      const driven = steers ? body.chassis.rearDrive < 1 : body.chassis.rearDrive > 0;
      const slip = driven ? (drive?.wheelspin ?? 0) * 12 : 0;
      const locked = drive?.locked && (!drive.handbrake || !steers || drive.brake > 0);
      const travelM = locked ? 0 : (Math.abs(v) + slip) * dt * (drive?.reverse ? -1 : 1) * (drive && drive.speedKmh < 0 ? -1 : 1);
      node.rotation.y = -turn;
      rotor.rotation.z = (rotor.rotation.z - travelM / r) % (Math.PI * 2);
    }
    // (the frame added this once the car was posed)
    if (drive) root.position.y += body.roadShake;
  }
  return { car, root, pose };
}

interface Shown { car: CarModel; root: Group }
const partsOf = ({ car, root }: Shown) => [root, car.body, ...car.wheels.flatMap((w) => [w.node, w.rotor])];

/** How far apart two models stand: the most any part is out, in m or in the parts of a quaternion. */
function apart(a: Shown, b: Shown): number {
  let most = 0;
  const others = partsOf(b);
  partsOf(a).forEach((part, i) => {
    const p = part.quaternion, q = others[i].quaternion;
    // (q and -q are the same way round)
    const sign = Math.sign(p.dot(q)) || 1;
    most = Math.max(most, part.position.distanceTo(others[i].position),
      Math.abs(p.x - sign * q.x), Math.abs(p.y - sign * q.y), Math.abs(p.z - sign * q.z), Math.abs(p.w - sign * q.w));
  });
  return most;
}

/** What a drive went through, so a test can tell it covered what it is there for. */
interface Seen { airborne: boolean; dropped: boolean; locked: boolean; spun: boolean; backwards: boolean; steered: boolean }

/** Drives the scene and the old formulas side by side and holds every frame's transforms together. */
function sideBySide(id: string, from: Omit<RigOptions, "car" | "hz">, ticks: number, script: (tick: number) => Controls): Seen {
  const rig = driveRig({ car: id, hz: HZ, ...from });
  const { scene, state } = rig;
  const now = { car: state.car, root: state.carRoot };
  const old = formerly(id, rig);
  old.pose(0);
  expect(apart(now, old), "set down").toBeLessThan(1e-9);
  const seen: Seen = { airborne: false, dropped: false, locked: false, spun: false, backwards: false, steered: false };
  const frame = scene.frame.bind(scene);
  let frames = 0;
  scene.frame = (dt, drive, look) => {
    frame(dt, drive, look);
    old.pose(dt, drive);
    expect(apart(now, old), `${id} frame ${++frames}`).toBeLessThan(1e-9);
    seen.airborne ||= state.airborne;
    seen.dropped ||= old.car.wheels.some((w) => w.node.position.y < w.restY - 0.005);
    seen.locked ||= drive.locked && Math.abs(drive.speedKmh) > 5;
    seen.spun ||= drive.wheelspin > 0.1;
    seen.backwards ||= Boolean(drive.reverse) && Math.abs(drive.speedKmh) > 5;
    seen.steered ||= Math.abs(state.motion.delta) > 0.01;
  };
  rig.run(ticks, script);
  return seen;
}

/** Up a grass bank at 140 km/h and off the top of it (see HILLTOP in cruise-drive-golden). */
const JUMP = { seed: 2, startS: 16800, lane: -45, turned: -0.6, kmh: 140 };
const PARKED = { car: "muscle_v8", hz: HZ, seed: 3, startS: 2380 };

describe("cruise car pose in the scene", () => {
  it.each(CARS)("stands %s on the road as the old formulas did", (id) => {
    const seen = sideBySide(id, { seed: 3, startS: 2380 }, 4 * TICKS_PER_S, (tick) =>
      tick < 12 ? { throttle: 1, steer: tick < 8 ? 0 : 0.4 } : { brake: 1, steer: -0.3 });
    expect(seen.steered).toBe(true);
    expect(seen.spun).toBe(true);
  }, 60_000);

  it.each(CARS)("flies and lands %s off the road as the old formulas did", (id) => {
    const seen = sideBySide(id, JUMP, 3 * TICKS_PER_S, () => ({ throttle: 1 }));
    expect(seen.airborne).toBe(true);
    expect(seen.dropped).toBe(true);
  }, 60_000);

  it("holds the rear wheels on the handbrake, and rolls backwards, as the old formulas did", () => {
    const slide = sideBySide("muscle_v8", { seed: 4, startS: 12820, kmh: 80 }, 2 * TICKS_PER_S, (tick) =>
      tick < 3 ? { throttle: 0.3, steer: 0.7 } : { steer: 0.7, handbrake: true });
    expect(slide.locked).toBe(true);
    const back = sideBySide("muscle_v8", { seed: 3, startS: 2380 }, 3 * TICKS_PER_S, (tick) => ({ throttle: 0.6, steer: 0.3, reverse: tick === 0 }));
    expect(back.backwards).toBe(true);
  }, 60_000);

  it("places the model from the pose it is given, not from the body", () => {
    const { state } = driveRig(PARKED);
    const pose = createPose(4);
    Object.assign(pose, { x: 10, y: 3, z: -7, yaw: 0.8, tiltP: 0.1, tiltR: -0.05, roll: 0.03, pitch: -0.02, heave: 0.01, steer: 0.2 });
    Object.assign(pose.wheels[2], { drop: -0.04, turned: 20 });
    state.applyPose(pose);
    expect(state.carRoot.position.toArray()).toEqual([10, 3, -7]);
    expect(state.carRoot.quaternion.angleTo(new Quaternion().setFromEuler(new Euler(-0.05, -0.8, 0.1, "YZX")))).toBeLessThan(1e-7);
    const { node, rotor, restY } = state.car.wheels[2];
    expect(node.position.y).toBeCloseTo(restY - 0.04, 12);
    expect(rotor.rotation.z).toBeCloseTo(-(20 % (Math.PI * 2)), 12);
    // the inner front wheel turns further than the angle asked for, the outer one less
    const [inner, outer] = state.car.wheels.filter((w) => w.front)
      .sort((a, b) => b.node.position.z - a.node.position.z).map((w) => -w.node.rotation.y);
    expect(inner).toBeGreaterThan(0.2);
    expect(outer).toBeLessThan(0.2);
    expect(outer).toBeGreaterThan(0.15);
  });

  it("looks over the bonnet the way the model was placed, whatever the body does", () => {
    const view = (own: number) => {
      const { scene, state } = driveRig(PARKED);
      // (the rig leaves the camera out: this puts the scene's own back)
      Reflect.deleteProperty(state, "placeCamera");
      const camera = scene as unknown as { placeCamera(dt: number, mode: "hood", v: number, snap: boolean): void };
      Object.assign(state, { cameraHeight: () => -100, yaw: own, tiltP: own / 10, tiltR: own / 10 });
      const pose = createPose(4);
      Object.assign(pose, { y: 50, yaw: 0.7, tiltP: 0.08 });
      state.applyPose(pose);
      camera.placeCamera(0, "hood", 0, true);
      return { eye: state.camera.position.clone(), ahead: state.camera.getWorldDirection(new Vector3()) };
    };
    const { eye, ahead } = view(-2);
    expect(ahead.angleTo(new Vector3(Math.cos(0.7) * Math.cos(0.08), Math.sin(0.08), Math.sin(0.7) * Math.cos(0.08)))).toBeLessThan(0.01);
    const other = view(1.5);
    expect(other.eye.distanceTo(eye)).toBeLessThan(1e-9);
    expect(other.ahead.angleTo(ahead)).toBeLessThan(1e-7);
  });

  it.each(CARS)("keeps the wheels of %s where they were when its model is swapped", (id) => {
    const rig = driveRig({ car: id, hz: HZ, ...JUMP });
    const { scene, state } = rig;
    let hanging = 0;
    while (hanging < 4 && rig.state.time < 3) {
      rig.run(1, () => ({ throttle: 1 }), () => { hanging = state.airborne ? hanging + 1 : 0; });
    }
    Object.assign(state.reflections, { attach() {} });
    const wheels = () => state.car.wheels.map((w) => ({ x: w.node.position.x, z: w.node.position.z, drop: w.node.position.y - w.restY, angle: w.rotor.rotation.z }));
    const stands = () => [state.carRoot, state.car.body].flatMap((o) => [...o.position.toArray(), ...o.quaternion.toArray()]);
    const before = wheels(), stood = stands();
    expect(before.every((w) => w.drop < -0.005 && w.angle !== 0)).toBe(true);

    // the authored model lists its wheels in its own order, its hubs a touch elsewhere
    const next = carOf(loadConfig(id));
    next.wheels.reverse();
    for (const w of next.wheels) w.node.position.x += 0.03;
    scene.setCarModel(next);
    expect(state.car).toBe(next);
    const after = wheels();
    before.forEach((was, i) => {
      const own = after[after.length - 1 - i];
      expect(own.x).toBeCloseTo(was.x + 0.03, 9);
      expect(own.z).toBeCloseTo(was.z, 9);
      expect(own.drop).toBeCloseTo(was.drop, 9);
      expect(own.angle).toBeCloseTo(was.angle, 9);
    });
    stands().forEach((v, i) => expect(v).toBeCloseTo(stood[i], 9));

    // and they turn on from there
    rig.run(1, () => ({ throttle: 1 }));
    expect(wheels().every((w, i) => w.angle !== after[i].angle)).toBe(true);
  }, 60_000);

  it("points the way the car was put back before the road is built", () => {
    const { scene, state } = sceneStub({ world: {} });
    scene.restore({ ...scene.placeNow, x: 5, z: 6, yaw: 1.2 });
    expect(state.applied.yaw).toBe(1.2);
    expect(state.carRoot.position.x).toBe(5);
    scene.setPaused(true);
    expect(state.pauseAngle).toBeCloseTo(1.2 + 2.3, 12);
  });
});

/** A car on bigger tyres at the back than the front. */
const SPOTS: WheelSpot[] = [
  { x: 1.4, z: -0.75, front: true, r: 0.31 }, { x: 1.4, z: 0.75, front: true, r: 0.31 },
  { x: -1.2, z: -0.75, front: false, r: 0.34 }, { x: -1.2, z: 0.75, front: false, r: 0.34 },
];

/** A car's body on a level, endless road, at rest. */
function level(rearDrive = 1) {
  const { state } = sceneStub({ chassis: { ...chassisOf(loadConfig("muscle_v8"), 4.5), rearDrive } });
  const { body } = state;
  body.fitWheels(SPOTS);
  body.stand(0);
  const pose = createPose(SPOTS.length);
  const step = (dt: number, controls: Partial<BodyControls>) => {
    body.step(dt, { speedKmh: 0, steer: 0, locked: false, wheelspin: 0, ...controls }, DRY);
    body.writePose(pose);
  };
  return { body, pose, step, turned: () => pose.wheels.map((w) => w.turned) };
}

describe("cruise car body's wheels", () => {
  it("knows each wheel's own radius from the model", () => {
    const { wheels, length } = carOf(loadConfig("muscle_v8"));
    expect(wheelSpots(wheels, length).map((w) => w.r)).toEqual(wheels.map((w) => w.r));
  });

  it("rolls each wheel through 100 m by its own radius, without wrapping", () => {
    for (const [speedKmh, reverse, way] of [[36, false, 1], [36, true, -1], [-36, false, -1]] as const) {
      const { step, turned } = level();
      for (let i = 0; i < 600; i++) step(1 / 60, { speedKmh, reverse });
      turned().forEach((t, i) => expect(t).toBeCloseTo(way * 100 / SPOTS[i].r, 6));
    }
  });

  it("spins only the driven wheels faster than the road", () => {
    for (const [rearDrive, front, rear] of [[1, 0, 6], [0, 6, 0], [0.6, 6, 6]]) {
      const { step, turned } = level(rearDrive);
      step(0.1, { speedKmh: 36, wheelspin: 0.5 });
      turned().forEach((t, i) => expect(t).toBeCloseTo((10 + (SPOTS[i].front ? front : rear)) * 0.1 / SPOTS[i].r, 9));
    }
  });

  it("keeps locked wheels still: all of them on the brakes, the rears on the handbrake", () => {
    const { step, turned } = level();
    for (let i = 0; i < 30; i++) step(1 / 60, { speedKmh: 36, locked: true, brake: 1 });
    turned().forEach((t) => expect(t).toBeCloseTo(0, 12));
    for (let i = 0; i < 30; i++) step(1 / 60, { speedKmh: 36, locked: true, handbrake: true, brake: 0 });
    turned().forEach((t, i) => expect(t).toBeCloseTo(SPOTS[i].front ? 5 / SPOTS[i].r : 0, 6));
    const held = turned();
    for (let i = 0; i < 30; i++) step(1 / 60, { speedKmh: 36, locked: true, handbrake: true, brake: 0.5 });
    expect(turned()).toEqual(held);
  });

  it("lets a wheel drop at its own rate but lifts it at once", () => {
    const { body, pose } = level();
    const hanging = -0.095 * 0.65;
    Object.assign(body, { airborne: true, y: 5 });
    body.stand(1 / 60);
    body.writePose(pose);
    for (const w of pose.wheels) expect(w.drop).toBeCloseTo(hanging * (1 - Math.exp(-24 / 60)), 12);
    for (let i = 0; i < 60; i++) {
      Object.assign(body, { y: 5, vy: 0 });
      body.stand(1 / 60);
    }
    body.writePose(pose);
    for (const w of pose.wheels) expect(w.drop).toBeCloseTo(hanging, 6);
    // (back on level ground, square to it)
    Object.assign(body, { airborne: false, y: 0, vy: 0, tiltP: 0, tiltR: 0 });
    body.stand(1 / 60);
    body.writePose(pose);
    for (const w of pose.wheels) expect(w.drop).toBeCloseTo(0, 12);
  });

  it("writes everything it stands by, the road's bumps in its height", () => {
    const { body, pose } = level();
    // (a quarter of the way along a rumble strip's ridge, where it lifts the car most)
    Object.assign(body, { x: 3, z: -4, yaw: 0.5, y: 12, tiltP: 0.1, tiltR: 0.2, roll: 0.3, pitch: 0.4, s: 0.2 });
    body.heave.value = 0.01;
    body.bumpPitch.value = 0.02;
    body.bumpRoll.value = 0.03;
    body.motion.delta = 0.05;
    body.roadFeedback.bump = 0.008;
    body.roadFeedback.rumble = 1;
    const wheels = [...pose.wheels];
    body.writePose(pose);
    expect(pose).toMatchObject({ x: 3, z: -4, yaw: 0.5, tiltP: 0.1, tiltR: 0.2, roll: 0.3, pitch: 0.4, heave: 0.01, bumpPitch: 0.02, bumpRoll: 0.03, steer: 0.05 });
    expect(pose.y).toBeCloseTo(12 + 0.008 + 0.002, 12);
    // (into the same wheels each time: nothing is made anew every frame)
    pose.wheels.forEach((w, i) => expect(w).toBe(wheels[i]));
  });
});
