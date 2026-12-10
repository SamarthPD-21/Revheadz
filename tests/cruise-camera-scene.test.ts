import { describe, expect, it } from "vitest";
import { Group, PerspectiveCamera, Vector3 } from "three";
import { CruiseScene, type CameraMode } from "../components/cruise/scene";
import { CameraSpring } from "../lib/cruise/camera";
import { GroundProbe } from "../lib/cruise/ground";
import { Landscape } from "../lib/cruise/terrain";
import { Barriers, barrierAt } from "../lib/cruise/barriers";
import { mulberry32 } from "../lib/cruise/noise";
import { surfaceY } from "../lib/cruise/road";

function fixture(height: (x: number, z: number) => number = () => 0) {
  const scene: CruiseScene = Object.create(CruiseScene.prototype);
  const state = {
    camera: new PerspectiveCamera(58, 16 / 9, 0.1, 9000),
    carRoot: new Group(), car: { length: 4.5, width: 1.9, root: new Group() },
    camMode: "chase" as CameraMode, cine: null as null | { until: number; shot: string; pos: Vector3 },
    cinePosition: new Vector3(), followSpring: new CameraSpring(), lookSpring: new CameraSpring(),
    headingSpring: { value: 0, velocity: 0 }, gradeSpring: { value: 0, velocity: 0 },
    cameraRoad: { x: 0, y: 0, z: 0, heading: 0, curvature: 0, grade: 0 },
    cameraRoof: 2.6, cameraAnchor: new Vector3(), cameraHeight: height, cameraArm: 1,
    cameraForward: new Vector3(), cameraPosition: new Vector3(), cameraTarget: new Vector3(),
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
  Object.assign(scene, fields);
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
    expect(state.camera.position.x).toBeGreaterThan(-4);
    for (let i = 0; i < 300; i++) state.placeCamera(1 / 60, "chase", 30, false);
    expect(state.camera.position.x).toBeLessThan(-5);
  });

  it("keeps a fully retracted camera above the vehicle when a rail blocks the arm", () => {
    for (const mode of ["chase", "far", "drone", "cinematic"] as const) {
      const { state } = fixture((x) => x < -0.1 ? 10 : 0);
      state.placeCamera(0, mode, 30, true);
      const p = state.camera.position;
      const inside = Math.abs(p.x) < state.car.length * 0.6 + 0.5 && Math.abs(p.z) < state.car.width * 0.5 + 0.5;
      if (inside) expect(p.y).toBeGreaterThanOrEqual(2.6);
      expect(p.y).toBeGreaterThanOrEqual(0.65);
    }
  });

  it("keeps Bonnet above the vehicle roof and nearby geometry", () => {
    const { state } = fixture(() => 4);
    state.placeCamera(0, "hood", 30, true);
    expect(state.camera.position.y).toBeGreaterThanOrEqual(4.65);
    const flat = fixture();
    flat.state.placeCamera(0, "hood", 30, true);
    expect(flat.state.camera.position.y).toBeGreaterThanOrEqual(2.25);
  });

  it("holds each Film shot for four to eight seconds even at a standstill", () => {
    const { state } = fixture();
    state.placeCamera(0, "cinematic", 0, true);
    const first = state.cine!;
    expect(first.until).toBeGreaterThanOrEqual(4);
    expect(first.until).toBeLessThanOrEqual(8);
    state.time = first.until - 0.01;
    state.placeCamera(1 / 60, "cinematic", 0, false);
    expect(state.cine).toBe(first);
    state.time = first.until;
    state.placeCamera(1 / 60, "cinematic", 0, false);
    expect(state.cine).not.toBe(first);
    expect(state.cine!.until - state.time).toBeGreaterThanOrEqual(4);
  });

  it("uses the drawn ground and conservative road and rail clearance", () => {
    const land = new Landscape(21);
    const probe = new GroundProbe(land), rails = new Barriers(land);
    let checkedRail = false;
    for (let s = 1400; s < 1800; s += 10) {
      const p = land.road.at(s);
      const d = barrierAt(s);
      const x = p.x - Math.sin(p.heading) * d, z = p.z + Math.cos(p.heading) * d;
      expect(probe.cameraHeight(x, z, rails)).toBeGreaterThanOrEqual(probe.at(x, z).y);
      if (rails.has(s, 1)) {
        expect(probe.cameraHeight(x, z, rails)).toBeGreaterThan(surfaceY(p, d) + 1.4);
        checkedRail = true;
      }
    }
    expect(checkedRail).toBe(true);
  }, 60_000);
});
