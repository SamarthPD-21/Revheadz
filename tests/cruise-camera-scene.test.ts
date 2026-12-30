import { describe, expect, it } from "vitest";
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, PerspectiveCamera, Quaternion, Vector3 } from "three";
import type { CameraMode } from "../components/cruise/scene";
import { FollowRig, CameraSpring, CameraObstruction } from "../lib/cruise/camera";
import { GroundProbe } from "../lib/cruise/ground";
import { Landscape } from "../lib/cruise/terrain";
import { Barriers, barrierAt } from "../lib/cruise/barriers";
import { mulberry32 } from "../lib/cruise/noise";
import { chassisOf, stepHandling } from "../lib/cruise/handling";
import { loadConfig } from "./helpers";
import { sceneStub } from "./sceneStub";
import { angleDelta, CAMERA_ANGULAR_SPEED } from "../lib/cruise/camera";
import { surfaceY } from "../lib/cruise/road";

function fixture(height: (x: number, z: number) => number = () => 0) {
  const state = {
    camera: new PerspectiveCamera(58, 16 / 9, 0.1, 9000),
    carRoot: new Group(), car: { length: 4.5, width: 1.9, root: new Group() },
    camMode: "chase" as CameraMode, cine: null as null | { until: number; shot: string; pos: Vector3 },
    cinePosition: new Vector3(), followRig: new FollowRig(), bonnetRoll: { value: 0, velocity: 0 }, droneBank: { value: 0, velocity: 0 }, tiltP: 0, tiltR: 0, followSpring: new CameraSpring(), lookSpring: new CameraSpring(),
    headingSpring: { value: 0, velocity: 0 }, gradeSpring: { value: 0, velocity: 0 },
    cameraRoad: { x: 0, y: 0, z: 0, heading: 0, curvature: 0, grade: 0 },
    cameraRoof: 1.8, bonnetEye: new Vector3(1, 1.4, 0), cameraAnchor: new Vector3(), cameraHeight: height, cameraArm: 1, obstruction: new CameraObstruction(), previousCameraRotation: new Quaternion(), previousCameraPosition: new Vector3(), lookOffset: new Vector3(),
    cameraForward: new Vector3(), cameraCarRotation: new Quaternion(), cameraPosition: new Vector3(), cameraTarget: new Vector3(),
    camLook: new Vector3(), lastCarPos: new Vector3(),
    orbit: { yaw: 0, pitch: 0, at: -10 }, camYaw: 0, yaw: 0, motion: { vy: 0, r: 0 },
    s: 0, time: 0, accelSm: 0, jolt: 0, fovBase: 58, shakeAllowed: false, pauseActive: false,
    footing: { d: 0, road: true },
    rand: mulberry32(77),
    land: { road: { at: (s: number, out: Record<string, number>) => Object.assign(out, { x: s, y: 0, z: 0, heading: 0, curvature: 0, grade: 0, halfWidth: 4.2 }) }, hills: () => 0 },
    placeCamera: (...args: [number, CameraMode, number, boolean]) => { void args; },
  };
  const { placeCamera: omitted, ...fields } = state;
  void omitted;
  const { scene } = sceneStub({ ...fields, cineState: { pos: fields.cinePosition, until: 0, side: 1, shot: "trackside" } });
  return { scene, state: scene as unknown as typeof state };
}

describe("cruise camera placement", () => {
  it("holds a steady car-relative position at 250 km/h in Chase and Far", () => {
    for (const mode of ["chase", "far"] as const) {
      const { state } = fixture();
      state.placeCamera(0, mode, 250 / 3.6, true);
      const offset = state.camera.position.x;
      for (let i = 0; i < 600; i++) {
        state.carRoot.position.x += 250 / 3.6 / 60;
        state.s = state.carRoot.position.x;
        state.time += 1 / 60;
        state.placeCamera(1 / 60, mode, 250 / 3.6, false);
        expect(state.camera.position.x - state.carRoot.position.x).toBeCloseTo(offset, 8);
      }
    }
  });

  it("lags behind a corner smoothly and recenters after looking around", () => {
    const { scene, state } = fixture();
    state.placeCamera(0, "chase", 30, true);
    state.yaw = 0.4;
    state.placeCamera(1 / 60, "chase", 30, false);
    expect(state.camYaw).toBeGreaterThan(0);
    expect(state.camYaw).toBeLessThan(0.4);
    scene.nudgeOrbit(100, 20);
    expect(state.orbit.yaw).toBeCloseTo(0.6);
    state.time = 1.49;
    state.placeCamera(1 / 60, "chase", 30, false);
    expect(state.orbit.yaw).toBeCloseTo(0.6);
    state.time = 1.5;
    state.placeCamera(1 / 60, "chase", 30, false);
    expect(state.orbit.yaw).toBeLessThan(0.6);
  });

  it("keeps Drone above rising ground after smoothing", () => {
    const { state } = fixture((x) => x < -5 ? 40 : 0);
    state.placeCamera(0, "drone", 30, true);
    for (let i = 0; i < 120; i++) {
      state.time += 1 / 60;
      state.placeCamera(1 / 60, "drone", 30, false);
      const p = state.camera.position;
      expect(p.y).toBeGreaterThanOrEqual((p.x < -5 ? 40 : 0) + 0.65);
    }
  });

  it("pulls inside an intervening rail and returns without crossing it", () => {
    let blocked = true;
    const height = (x: number) => blocked && x < -3 && x > -4 ? 8 : 0;
    const { state } = fixture(height);
    state.placeCamera(0, "chase", 30, true);
    expect(state.camera.position.x).toBeGreaterThan(-3);
    blocked = false;
    const before = state.camera.position.x;
    state.placeCamera(1 / 60, "chase", 30, false);
    expect(state.camera.position.x).toBeLessThan(before);
    expect(state.camera.position.y).toBeGreaterThan(0.5);
    for (let i = 0; i < 300; i++) state.placeCamera(1 / 60, "chase", 30, false);
    expect(state.camera.position.x).toBeLessThan(-5);
  });

  it("keeps a fully retracted camera above the vehicle when a rail blocks the arm", () => {
    for (const mode of ["chase", "far", "drone", "cinematic"] as const) {
      const { state } = fixture((x) => x < -0.1 ? 10 : 0);
      state.placeCamera(0, mode, 30, true);
      const p = state.camera.position;
      const inside = Math.abs(p.x) < state.car.length * 0.6 + 0.5 && Math.abs(p.z) < state.car.width * 0.5 + 0.5;
      if (inside) expect(p.y).toBeGreaterThanOrEqual(1.8);
      expect(p.y).toBeGreaterThanOrEqual(0.65);
    }
  });

  it("ignores foliage and trunks while terrain retracts Chase and Far without climbing", () => {
    for (const mode of ["chase", "far"] as const) {
      let blocked = false;
      const height = (x: number) => blocked && x < -3 ? 40 : 0;
      const { scene, state } = fixture(height);
      const solid = scene as unknown as { solidCameraHeight(x: number, z: number): number };
      Object.assign(scene, {
        probe: { cameraHeight: height },
        world: { barriers: {}, cameraCanopy: { height: () => { throw new Error("Vegetation reached the collision query"); } } },
      });
      state.cameraHeight = solid.solidCameraHeight.bind(scene);
      state.placeCamera(0, mode, 30, true);
      const original = state.camera.position.clone();
      for (let frame = 0; frame < 180; frame++) {
        blocked = frame >= 30 && frame < 120;
        state.time += 1 / 60;
        state.placeCamera(1 / 60, mode, 30, false);
        const p = state.camera.position;
        expect(p.y).toBeLessThanOrEqual(original.y + 1e-8);
        expect(p.y).toBeGreaterThan(height(p.x) + 0.45);
        const horizontal = Math.hypot(p.x - state.camLook.x, p.z - state.camLook.z);
        expect(Math.atan2(p.y - state.camLook.y, horizontal) * 180 / Math.PI).toBeLessThanOrEqual(25 + 1e-8);
        if (blocked) expect(p.x).toBeGreaterThan(-3);
      }
      expect(state.camera.position.x).toBeLessThan(-5);
    }
  });

  it("bounds Chase and Far pitch on steep off-road slopes and when looking down", () => {
    for (const mode of ["chase", "far"] as const) {
      const { state } = fixture();
      Object.assign(state, { footing: { d: 30, road: false }, tiltP: -0.9 });
      state.placeCamera(0, mode, 0, true);
      state.orbit.pitch = 1.2;
      state.orbit.at = state.time;
      for (let frame = 0; frame < 120; frame++) {
        state.placeCamera(1 / 60, mode, 0, false);
        const p = state.camera.position, t = state.camLook;
        expect(Math.atan2(p.y - t.y, Math.hypot(p.x - t.x, p.z - t.z)) * 180 / Math.PI).toBeLessThanOrEqual(25 + 1e-8);
      }
    }
  });

  it("places Bonnet at bonnet height and clears nearby geometry", () => {
    const { state } = fixture(() => 4);
    state.placeCamera(0, "hood", 30, true);
    expect(state.camera.position.y).toBeGreaterThanOrEqual(4.25);
    const flat = fixture();
    flat.state.placeCamera(0, "hood", 30, true);
    expect(flat.state.camera.position.y).toBeCloseTo(flat.state.bonnetEye.y);
  });

  it("holds each Film shot for four to eight seconds even at a standstill", () => {
    const { state } = fixture();
    state.placeCamera(0, "cinematic", 0, true);
    const first = { ...state.cine! };
    expect(first.until).toBeGreaterThanOrEqual(4);
    expect(first.until).toBeLessThanOrEqual(8);
    state.time = first.until - 0.01;
    state.placeCamera(1 / 60, "cinematic", 0, false);
    expect(state.cine!.until).toBe(first.until);
    state.time = first.until;
    state.placeCamera(1 / 60, "cinematic", 0, false);
    expect(state.cine!.until).toBeGreaterThan(first.until);
    expect(state.cine!.until - state.time).toBeGreaterThanOrEqual(4);
  });

  it("uses the drawn ground and road clearance without treating thin rails as walls", () => {
    const land = new Landscape(21);
    const probe = new GroundProbe(land), rails = new Barriers(land);
    let checkedRail = false;
    for (let s = 1400; s < 1800; s += 10) {
      const p = land.road.at(s);
      const d = barrierAt(s);
      const x = p.x - Math.sin(p.heading) * d, z = p.z + Math.cos(p.heading) * d;
      expect(probe.cameraHeight(x, z)).toBeGreaterThanOrEqual(probe.at(x, z).y);
      if (rails.has(s, 1)) {
        expect(probe.cameraHeight(x, z)).toBeLessThan(surfaceY(p, d) + 1.4);
        checkedRail = true;
      }
    }
    expect(checkedRail).toBe(true);
  }, 60_000);
});

describe("camera motion and composition", () => {
  it("keeps Chase and Far framed with bounded acceleration and jerk at 250 km/h with 8–25 ms frames", () => {
    const land = new Landscape(21);
    const sample = { x: 0, y: 0, z: 0, heading: 0, grade: 0, curvature: 0 };
    const speed = 250 / 3.6;
    const random = mulberry32(416);
    for (const mode of ["chase", "far"] as const) {
      for (const aspect of [16 / 9, 0.65]) {
        const { state } = fixture(() => -1000);
        Object.assign(state, { land });
        state.camera.aspect = aspect;
        let s = 1500;
        const positions = [new Vector3(), new Vector3()];
        const velocities = [new Vector3(), new Vector3()];
        const accelerations = [new Vector3(), new Vector3()];
        const nextVelocity = new Vector3(), nextAcceleration = new Vector3(), deltaAcceleration = new Vector3();
        let previousDt = 0, olderDt = 0;
        let maxAcceleration = 0, maxJerk = 0;
        for (let frame = 0; s < 16000; frame++) {
          const dt = 0.008 + random() * 0.017;
          if (frame) s += speed * dt;
          land.road.at(s, sample);
          state.s = s;
          state.yaw = sample.heading;
          state.motion.r = sample.curvature * speed;
          state.carRoot.position.set(sample.x, sample.y, sample.z);
          state.time += dt;
          state.placeCamera(dt, mode, speed, frame === 0);
          state.camera.updateMatrixWorld();
          for (const along of [-2.25, 2.25]) {
            for (const across of [-0.95, 0.95]) {
              for (const y of [0, 1.8]) {
                const projected = new Vector3(sample.x + Math.cos(sample.heading) * along - Math.sin(sample.heading) * across,
                  sample.y + y, sample.z + Math.sin(sample.heading) * along + Math.cos(sample.heading) * across).project(state.camera);
                expect(Math.abs(projected.x)).toBeLessThan(0.93);
                expect(Math.abs(projected.y)).toBeLessThan(0.93);
                expect(projected.z).toBeGreaterThan(-1);
                expect(projected.z).toBeLessThan(1);
              }
            }
          }
          for (let i = 0; i < 2; i++) {
            const point = i ? state.camLook : state.camera.position;
            if (frame > 0) {
              nextVelocity.copy(point).sub(positions[i]).divideScalar(dt);
              if (frame > 1) {
                const velocityDt = (dt + previousDt) / 2;
                nextAcceleration.copy(nextVelocity).sub(velocities[i]).divideScalar(velocityDt);
                if (frame > 120) {
                  maxAcceleration = Math.max(maxAcceleration, nextAcceleration.length());
                  const accelerationDt = (dt + previousDt + olderDt) / 3;
                  const jerk = deltaAcceleration.copy(nextAcceleration).sub(accelerations[i]).length() / accelerationDt;
                  maxJerk = Math.max(maxJerk, jerk);
                }
                accelerations[i].copy(nextAcceleration);
              }
              velocities[i].copy(nextVelocity);
            }
            positions[i].copy(point);
          }
          olderDt = previousDt;
          previousDt = dt;
        }
        expect(maxAcceleration).toBeLessThan(90);
        expect(maxJerk).toBeLessThan(250);
      }
    }
  }, 60_000);

  it("uses the bounding box to frame small, large and low cars in the lower third", () => {
    for (const length of [3, 4.5, 5.8]) {
      for (const roof of [0.7, 1.8]) {
        for (const mode of ["chase", "far"] as const) {
          const { state } = fixture(() => 0.15);
          state.car.length = length;
          state.cameraRoof = roof;
          state.placeCamera(0, mode, 0, true);
          expect(-state.camera.position.x).toBeCloseTo(length * (mode === "far" ? 3.2 : 2.2));
          state.camera.updateMatrixWorld();
          const centre = new Vector3(0, roof * 0.4, 0).project(state.camera);
          expect(centre.y).toBeLessThan(0);
          expect(centre.y).toBeGreaterThan(-0.6);
        }
      }
    }
  });

  it("gives Drone genuine position lag, a shallow overhead view, and a small bank", () => {
    const { state } = fixture();
    state.placeCamera(0, "drone", 0, true);
    expect(state.camera.position.x).toBeCloseTo(-18);
    expect(state.camera.position.y).toBeCloseTo(10);
    const before = state.camera.position.x;
    state.carRoot.position.x += 2;
    state.motion.r = 0.5;
    state.placeCamera(1 / 60, "drone", 0, false);
    expect(state.camera.position.x - before).toBeGreaterThan(0);
    expect(state.camera.position.x - before).toBeLessThan(0.1);
    expect(state.camera.up.y).toBeGreaterThan(0.99);
    expect(Math.atan2(state.camera.position.y - state.camLook.y, Math.abs(state.camera.position.x - state.carRoot.position.x)) * 180 / Math.PI).toBeGreaterThan(20);
  });

  it("holds a roadside Film camera fixed while panning and snaps all modes after teleport", () => {
    const { state } = fixture();
    state.rand = () => 0;
    state.placeCamera(0, "cinematic", 40, true);
    const position = state.camera.position.clone();
    for (let i = 0; i < 120; i++) {
      state.carRoot.position.x += 40 / 60;
      state.time += 1 / 60;
      state.placeCamera(1 / 60, "cinematic", 40, false);
      expect(state.camera.position.distanceTo(position)).toBeLessThan(1e-8);
    }
    for (const mode of ["chase", "far", "hood", "drone", "cinematic"] as const) {
      state.carRoot.position.set(1000, 3, 0);
      state.s = 1000;
      state.placeCamera(1 / 60, mode, 40, false);
      state.carRoot.position.x += 1000;
      state.s += 1000;
      state.placeCamera(1 / 60, mode, 40, false);
      expect(state.camera.position.distanceTo(state.carRoot.position)).toBeLessThan(200);
    }
  });

  it("filters Bonnet pitch and roll while keeping heading attached and supports looking around in every mode", () => {
    for (const mode of ["chase", "far", "hood", "drone", "cinematic"] as const) {
      const { scene, state } = fixture();
      state.placeCamera(0, mode, 30, true);
      scene.nudgeOrbit(100, 20);
      expect(state.orbit.yaw).toBeCloseTo(0.6);
    }
    const { state } = fixture();
    state.placeCamera(0, "hood", 30, true);
    state.yaw = 0.4; state.tiltP = 0.1; state.tiltR = 0.08;
    state.placeCamera(1 / 60, "hood", 30, false);
    const direction = state.camLook.clone().sub(state.camera.position).normalize();
    expect(Math.atan2(direction.z, direction.x)).toBeGreaterThan(0);
    expect(Math.atan2(direction.z, direction.x)).toBeLessThan(2.8 / 60);
    expect(direction.y).toBeGreaterThan(0);
    expect(direction.y).toBeLessThan(0.005);
    expect(Math.abs(state.camera.up.z)).toBeLessThan(0.005);
  });
});


it("tracks alongside bends for aerial Film shots and orbits slowly on straights", () => {
  const aerial = fixture().state;
  aerial.land.hills = () => -20;
  aerial.placeCamera(0, "cinematic", 30, true);
  expect(aerial.cine!.shot).toBe("helicopter");
  const before = aerial.camera.position.clone();
  for (let i = 0; i < 180; i++) {
    aerial.time += 1 / 60;
    aerial.yaw = 0.5 * i / 180;
    aerial.carRoot.position.x += 0.5;
    aerial.placeCamera(1 / 60, "cinematic", 30, false);
  }
  expect(aerial.camera.position.x - before.x).toBeGreaterThan(70);
  const offset = aerial.camera.position.clone().sub(aerial.carRoot.position);
  expect(offset.x).toBeLessThan(-3);
  expect(offset.y).toBeCloseTo(16);
  const orbit = fixture().state;
  orbit.rand = () => 0.5;
  orbit.placeCamera(0, "cinematic", 0, true);
  expect(orbit.cine!.shot).toBe("orbit");
  const start = orbit.camera.position.clone();
  for (let i = 0; i < 120; i++) {
    orbit.time += 1 / 60;
    orbit.placeCamera(1 / 60, "cinematic", 0, false);
  }
  expect(orbit.camera.position.distanceTo(start)).toBeGreaterThan(0.5);
  expect(orbit.camera.position.distanceTo(start)).toBeLessThan(4);
});


describe("camera terrain and framing sweep", () => {
  it.each(["chase", "far", "hood", "drone", "cinematic"] as const)("keeps %s safe for three seconds across road features and off-road headings", (mode) => {
    const land = new Landscape(21);
    land.road.ensure(35000);
    const probe = new GroundProbe(land);
    const height = (x: number, z: number) => probe.cameraHeight(x, z);
    const centre = new Vector3(), local = new Vector3(), direction = new Vector3();
    const point = { x: 0, y: 0, z: 0, heading: 0, curvature: 0, grade: 0 };
    for (const start of [1500, 2500, 4500, 6000, 7000, 8500, 10000, 12000, 14000, 20000, 27000, 32000]) {
      for (const [offset, turn, slope] of [[1.8, 0, 0], [12, Math.PI / 2, 0.65], [45, Math.PI, -0.8], [-70, 0, 0.8]]) {
        const { state } = fixture(height);
        Object.assign(state, { land });
        state.camMode = mode;
        state.placeCamera(0, mode, 30, true);
        for (let frame = 0; frame <= 180; frame++) {
          const s = start + frame * 0.5;
          land.road.at(s, point);
          const x = point.x - Math.sin(point.heading) * offset;
          const z = point.z + Math.cos(point.heading) * offset;
          const footing = probe.at(x, z);
          state.s = s;
          state.yaw = point.heading + turn;
          state.tiltP = offset === 1.8 ? Math.atan(point.grade) : slope;
          state.carRoot.position.set(x, footing.y, z);
          state.tiltR = offset === 1.8 ? 0 : 0.35 * Math.sign(offset);
          state.carRoot.rotation.set(state.tiltR, -state.yaw, state.tiltP, "YZX");
          state.footing = footing;
          state.time += 1 / 60;
          state.placeCamera(1 / 60, mode, 30, false);
          state.camera.updateMatrixWorld();
          const camera = state.camera;
          const label = `${mode} s=${s} offset=${offset} frame=${frame}`;
          expect(camera.position.y - height(camera.position.x, camera.position.z), label).toBeGreaterThanOrEqual(0.5 - 1e-7);
          camera.getWorldDirection(direction);
          const pitch = Math.asin(direction.y) * 180 / Math.PI;
          expect(pitch, label).toBeGreaterThanOrEqual(-30 - 1e-6);
          expect(pitch, label).toBeLessThanOrEqual(8 + 1e-6);
          local.copy(camera.position).sub(state.carRoot.position).applyQuaternion(state.carRoot.quaternion.clone().invert());
          if (mode === "hood") {
            expect(local.y, label).toBeGreaterThan(1.04);
          } else {
            expect(Math.abs(local.x) > 2.25 || Math.abs(local.z) > 0.95 || local.y > 1.8, label).toBe(true);
          }
          if (mode === "chase" || mode === "far" || mode === "drone") {
            centre.set(0, 0.9, 0).applyQuaternion(state.carRoot.quaternion).add(state.carRoot.position).project(camera);
            expect(Math.abs(centre.x), label).toBeLessThan(state.cameraArm < 0.999 ? 0.9 : 0.6);
            expect(Math.abs(centre.y), label).toBeLessThan(state.cameraArm < 0.999 ? 0.9 : 0.6);
            expect(centre.z, label).toBeGreaterThan(-1);
            expect(centre.z, label).toBeLessThan(1);
          }
        }
      }
    }
  }, 60_000);
});

it("measures the bonnet surface in car space when a model loads on a slope", () => {
  const { scene, state } = fixture();
  const body = new Group();
  state.car.root.add(body);
  const material = new MeshBasicMaterial();
  const bonnet = new Mesh(new BoxGeometry(4.5, 0.9, 1.9), material);
  bonnet.position.set(2.25, 0.45, 0);
  const cabin = new Mesh(new BoxGeometry(1.5, 0.9, 1.6), material);
  cabin.position.set(1.8, 1.35, 0);
  body.add(bonnet, cabin);
  const wheels = [[3.6, true], [0.9, false]].map(([x, front]) => {
    const node = new Group();
    node.position.set(x as number, 0.3, 0.8);
    const rotor = new Group();
    node.add(rotor);
    return { node, rotor, r: 0.3, front };
  });
  Object.assign(state.car, { body, wheels, exhausts: [], headlights: [] });
  Object.assign(scene, { reflections: { attach() {} } });
  const mount = scene as unknown as { mountCar(): void; flames: { dispose(): void }; wheelSpots: { x: number; z: number; front: boolean }[]; contacts: { height: Float64Array } };
  for (const tilt of [0, 0.8, -0.8]) {
    state.carRoot.position.set(1000, 40, -800);
    state.carRoot.rotation.set(0.2, -1.3, tilt, "YZX");
    mount.mountCar();
    expect(state.cameraRoof).toBeCloseTo(1.8, 6);
    expect(state.bonnetEye.x).toBeCloseTo(4.5 * 0.22, 6);
    expect(state.bonnetEye.y).toBeCloseTo(0.9 + 0.36, 6);
    // the wheels are found where this model has them, whichever way the car stands
    expect(mount.wheelSpots.map((w) => w.front)).toEqual([true, false]);
    expect(mount.wheelSpots[0].x).toBeCloseTo(1.35, 9);
    expect(mount.wheelSpots[1].x).toBeCloseTo(-1.35, 9);
    expect(mount.wheelSpots.every((w) => w.z === 0.8)).toBe(true);
    expect(mount.contacts.height.length).toBe(2);
  }
  mount.flames.dispose();
  bonnet.geometry.dispose(); cabin.geometry.dispose(); material.dispose();
});


describe("camera collision sequences", () => {
  const cases = ["glance80", "glance150", "glance250", "head-on", "bounce", "spin", "pole", "bridge-pier", "dead-stop", "reverse"] as const;
  it.each(["chase", "far", "drone", "hood"] as const)("keeps %s continuous through impacts with jittered frame times", (mode) => {
    const land = new Landscape(7);
    const probe = new GroundProbe(land), barriers = new Barriers(land);
    const chassis = chassisOf(loadConfig("supra_mk4"), 4.5);
    for (const script of cases) {
      const { scene, state } = fixture((x, z) => probe.cameraHeight(x, z));
      const p = land.road.at(7200);
      const contact = scene as unknown as {
        fx: number; fz: number; glance: { yaw: number; t: number } | null;
        railCheck(nx: number, nz: number, wx: number, wz: number, v: number): [number, number] | null;
      };
      const motion = { vy: 0, r: 0, delta: 0 };
      const d = barrierAt(7200) - 3;
      Object.assign(scene, {
        land, probe, world: { barriers }, chassis, motion, pt: { ...p },
        fx: p.x - Math.sin(p.heading) * d, fz: p.z + Math.cos(p.heading) * d,
        lastD: d, impact: null, glance: null,
        puffs: { emit() {} },
      });
      state.yaw = p.heading + (script === "head-on" ? Math.PI / 2 : 0.3);
      let speed = (script === "glance80" ? 80 : script === "glance250" ? 250 : 150) / 3.6;
      state.carRoot.position.set(contact.fx, probe.at(contact.fx, contact.fz).y, contact.fz);
      state.s = 7200;
      state.shakeAllowed = true;
      state.placeCamera(0, mode, speed, true);
      const before = new Vector3(), carBefore = new Vector3(), direction = new Vector3();
      const rotation = new Quaternion();
      let hits = 0, forced = false, elapsed = 0;
      let armDirection = 0, armChanges = 0, previousArm = state.cameraArm;
      for (let frame = 0; elapsed < 4; frame++) {
        const dt = 0.008 + frame % 18 * 0.001;
        elapsed += dt;
        before.copy(state.camera.position); carBefore.copy(state.carRoot.position); rotation.copy(state.camera.quaternion);
        const oldYaw = state.yaw;
        const oldFov = state.camera.fov;
        stepHandling(motion, chassis, { vx: Math.abs(speed), steer: 0, accel: 0, mu: 1 }, dt);
        state.yaw += motion.r * dt;
        if (contact.glance) {
          state.yaw += angleDelta(contact.glance.yaw - state.yaw) * -Math.expm1(-9 * dt);
          contact.glance.t -= dt;
          if (contact.glance.t <= 0) contact.glance = null;
        }
        if (script === "bounce" && elapsed > 0.6) state.yaw += 0.8 * dt;
        if (script === "spin" && hits) state.yaw += 4 * dt;
        if (!forced && elapsed >= 0.5 && ["pole", "bridge-pier", "dead-stop", "reverse"].includes(script)) {
          speed = script === "dead-stop" || script === "reverse" ? 0 : -speed * 0.08;
          motion.vy = script === "dead-stop" ? 0 : -3;
          motion.r = script === "bridge-pier" ? 3 : 0;
          state.jolt = script === "pole" ? 0.3 : 1;
          forced = true;
        }
        if (script === "reverse" && elapsed > 1) speed = -8;
        state.yaw = angleDelta(state.yaw);
        const wx = Math.cos(state.yaw) * speed - Math.sin(state.yaw) * motion.vy;
        const wz = Math.sin(state.yaw) * speed + Math.cos(state.yaw) * motion.vy;
        const nx = contact.fx + wx * dt, nz = contact.fz + wz * dt;
        const kept = contact.railCheck(nx, nz, wx, wz, Math.abs(speed));
        contact.fx = kept ? kept[0] : nx;
        contact.fz = kept ? kept[1] : nz;
        const impact = scene.takeImpact();
        if (impact) { speed *= impact.share; hits++; }
        const ground = probe.at(contact.fx, contact.fz);
        state.s = ground.s;
        state.footing = ground;
        state.carRoot.position.set(contact.fx, ground.y, contact.fz);
        state.carRoot.rotation.set(0, -state.yaw, 0);
        state.time += dt;
        state.placeCamera(dt, mode, speed, false);
        state.camera.updateMatrixWorld();
        const label = `${mode} ${script} frame=${frame}`;
        expect(Math.abs(state.camera.fov - oldFov), label).toBeLessThanOrEqual(10 * dt + 1e-7);
        const cameraAngle = rotation.angleTo(state.camera.quaternion);
        const carAngle = Math.abs(angleDelta(state.yaw - oldYaw));
        expect(cameraAngle, label).toBeLessThanOrEqual(CAMERA_ANGULAR_SPEED * dt + 1e-7);
        expect(cameraAngle - carAngle, label).toBeLessThan(4.1 * Math.PI / 180 + 1e-7);
        expect(before.distanceTo(state.camera.position) - carBefore.distanceTo(state.carRoot.position), label).toBeLessThan(70 * dt + 0.1);
        expect(Math.abs(state.camera.fov - (mode === "hood" ? 66 : mode === "drone" ? 48 : 58)), label).toBeLessThanOrEqual(8.01);
        if (mode !== "hood") {
          direction.set(contact.fx, ground.y + 0.9, contact.fz).project(state.camera);
          expect(Math.abs(direction.x), label).toBeLessThan(0.9);
          expect(Math.abs(direction.y), label).toBeLessThan(0.9);
          expect(direction.z, label).toBeGreaterThan(-1);
          expect(direction.z, label).toBeLessThan(1);
        }
        const change = state.cameraArm - previousArm;
        if (Math.abs(change) > 0.002) {
          if (armDirection && armDirection !== Math.sign(change)) armChanges++;
          armDirection = Math.sign(change);
        }
        previousArm = state.cameraArm;
      }
      if (script.startsWith("glance") || script === "head-on" || script === "bounce" || script === "spin") expect(hits, script).toBeGreaterThan(0);
      if (script === "bounce") expect(hits, `${mode} repeated contacts`).toBeGreaterThan(2);
      expect(armChanges, `${mode} ${script}`).toBeLessThanOrEqual(4);
    }
  }, 60_000);
});


it("latches scene obstruction distance through alternating missed samples", () => {
  for (const mode of ["chase", "far", "drone"] as const) {
    let blocked = false;
    const { state } = fixture((x) => blocked && x < -4 && x > -5 ? 6 : 0);
    state.placeCamera(0, mode, 0, true);
    let previous = state.obstruction.distance, direction = 0, changes = 0;
    for (let frame = 0; frame < 240; frame++) {
      const dt = 0.008 + frame % 18 * 0.001;
      blocked = frame < 120 && frame % 3 !== 0;
      state.time += dt;
      state.placeCamera(dt, mode, 0, false);
      const delta = state.obstruction.distance - previous;
      if (Math.abs(delta) > 1e-5) {
        if (direction && direction !== Math.sign(delta)) changes++;
        direction = Math.sign(delta);
      }
      previous = state.obstruction.distance;
    }
    expect(changes, mode).toBeLessThanOrEqual(1);
  }
});

it("scales a brief impact shake and respects the saved shake switch in every driving view", () => {
  for (const mode of ["chase", "far", "drone", "hood"] as const) {
    const views = [0, 0.25, 1, 1].map((jolt, index) => {
      const { state } = fixture();
      state.placeCamera(0, mode, 0, true);
      state.jolt = jolt;
      state.shakeAllowed = index !== 3;
      state.time = 0.05;
      state.placeCamera(1 / 60, mode, 0, false);
      return state;
    });
    const small = views[0].camera.quaternion.angleTo(views[1].camera.quaternion);
    const large = views[0].camera.quaternion.angleTo(views[2].camera.quaternion);
    expect(large, mode).toBeGreaterThan(0);
    expect(large, mode).toBeLessThan(0.006);
    expect(small / large, mode).toBeCloseTo(0.25, 5);
    expect(views[0].camera.quaternion.angleTo(views[3].camera.quaternion), mode).toBeLessThan(1e-7);
    for (let frame = 0; frame < 60; frame++) views[2].placeCamera(1 / 60, mode, 0, false);
    expect(views[2].jolt, mode).toBeLessThan(0.00001);
  }
});
