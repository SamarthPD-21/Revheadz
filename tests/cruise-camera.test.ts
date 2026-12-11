import { describe, expect, it } from "vitest";
import { FollowRig, CameraObstruction, CAMERA_ANGULAR_SPEED, dampCameraAngle, clampFollowPitch, CameraSpring, cameraClearFraction, cameraFloor, cameraShake, cameraSpeedFov, dampCritical, dampTracking, filmDuration, filmShot, orbitRecentering } from "../lib/cruise/camera";
import { cameraModeOf } from "../components/cruise/cameraMode";
import { DEFAULTS, graphicsOf } from "../components/cruise/settings";
import { createPadState, readPad } from "../lib/cruise/gamepad";

describe("cruise cameras", () => {
  it("critically damps without overshooting and matches across frame rates", () => {
    for (const hz of [30, 60, 120, 240]) {
      const spring = { value: 0, velocity: 0 };
      let previous = 0;
      for (let i = 0; i < hz; i++) {
        dampCritical(spring, 10, 8, 1 / hz);
        expect(spring.value).toBeGreaterThanOrEqual(previous);
        expect(spring.value).toBeLessThan(10);
        previous = spring.value;
      }
      expect(spring.value).toBeCloseTo(10 * (1 - 9 * Math.exp(-8)), 10);
    }
  });

  it("stays finite across a long frame and preserves state for zero time", () => {
    const spring = { value: 2, velocity: 7 };
    dampCritical(spring, 10, 8, 0);
    expect(spring).toEqual({ value: 2, velocity: 7 });
    dampCritical(spring, 10, 8, 30);
    expect(spring.value).toBe(10);
    expect(Number.isFinite(spring.velocity)).toBe(true);
  });

  it("reuses vector state and resets all velocities", () => {
    const spring = new CameraSpring();
    const position = { x: 0, y: 0, z: 0 };
    const target = { x: 1, y: 2, z: 3 };
    const velocity = spring.velocity;
    spring.step(position, target, 8, 0.1);
    expect(position.x).toBeGreaterThan(0);
    expect(position.y).toBeCloseTo(position.x * 2);
    expect(position.z).toBeCloseTo(position.x * 3);
    expect(spring.velocity).toBe(velocity);
    spring.reset();
    expect(velocity).toEqual({ x: 0, y: 0, z: 0 });
  });

  it("clamps above terrain and water, and sweeps the entire camera arm", () => {
    expect(cameraFloor(-10, 5, 0)).toBe(5.65);
    expect(cameraFloor(-10, -5, 0)).toBe(0.65);
    expect(cameraFloor(10, 5, 0)).toBe(10);
    const origin = { x: 0, y: 2, z: 0 }, end = { x: 10, y: 2, z: 0 };
    expect(cameraClearFraction(origin, end, () => 0)).toBe(1);
    const rail = (x: number) => x >= 4 && x <= 5 ? 3 : 0;
    const fraction = cameraClearFraction(origin, end, rail);
    expect(fraction).toBeGreaterThan(0);
    expect(fraction * 10).toBeLessThan(4);
    expect(cameraClearFraction(origin, origin, () => 0)).toBe(1);
    expect(cameraClearFraction(origin, end, () => 3)).toBe(0);
  });

  it("widens gently with speed, capped at eight degrees", () => {
    expect(cameraSpeedFov(0)).toBe(0);
    expect(cameraSpeedFov(40)).toBe(4);
    expect(cameraSpeedFov(250 / 3.6)).toBeLessThan(8);
    expect(cameraSpeedFov(200)).toBe(8);
    expect(cameraSpeedFov(-200)).toBe(8);
  });

  it("keeps road shake off through 180 km/h and respects its switch", () => {
    expect(cameraShake(50, false, true)).toBe(0);
    expect(cameraShake(70, false, true)).toBeGreaterThan(0);
    expect(cameraShake(20, true, true)).toBeGreaterThan(0);
    expect(cameraShake(200, true, true)).toBeLessThan(0.002);
    expect(cameraShake(200, true, false)).toBe(0);
  });

  it("waits 1.5 seconds after the last look input", () => {
    expect(orbitRecentering(11.49, 10)).toBe(false);
    expect(orbitRecentering(11.5, 10)).toBe(true);
  });

  it("uses four to eight second shots and favors aerial views of bends and bridges", () => {
    expect(filmDuration(0)).toBe(4);
    expect(filmDuration(1)).toBe(8);
    expect(filmShot(0, false, 0)).toBe("trackside");
    expect(filmShot(0, false, 1)).toBe("low");
    expect(filmShot(0, false, 0.6)).toBe("orbit");
    expect(filmShot(0.01, false, 0)).toBe("helicopter");
    expect(filmShot(0, true, 0)).toBe("helicopter");
  });

  it("preserves saved values, maps old labels and defaults unknown values", () => {
    for (const value of ["chase", "far", "hood", "drone", "cinematic"] as const) expect(cameraModeOf(value)).toBe(value);
    expect(cameraModeOf("Bonnet")).toBe("hood");
    expect(cameraModeOf(" Film ")).toBe("cinematic");
    expect(cameraModeOf("cockpit")).toBe("hood");
    for (const value of [null, undefined, 123, "removed"]) expect(cameraModeOf(value)).toBe("chase");
    expect(DEFAULTS.shake).toBe(true);
    expect(graphicsOf({ ...DEFAULTS, shake: false }).shake).toBe(false);
  });

  it("reads the right stick with a deadzone and clears it on disconnect", () => {
    const state = createPadState();
    readPad({ index: 0, mapping: "standard", connected: true, axes: [0, 0, 0.56, -0.56], buttons: [] }, state);
    expect(state.lookX).toBeCloseTo(0.5);
    expect(state.lookY).toBeCloseTo(-0.5);
    expect(state.active).toBe(true);
    readPad(null, state);
    expect(state.lookX).toBe(0);
    expect(state.lookY).toBe(0);
  });
});


describe("follow camera pitch", () => {
  it("limits downward pitch without moving the arm sideways", () => {
    const target = { x: 0, y: 2, z: 0 };
    const position = { x: -10, y: 30, z: 0 };
    clampFollowPitch(position, target);
    expect(position.x).toBe(-10);
    expect(Math.atan2(position.y - target.y, 10) * 180 / Math.PI).toBeCloseTo(25);
  });
});

describe("moving camera springs", () => {
  it("integrates a moving target identically under jittered and fixed frame times", () => {
    for (const jitter of [false, true]) {
      const state = { value: 0, velocity: 0, previousTarget: 0 };
      let time = 0, frame = 0;
      while (time < 1) {
        const dt = Math.min(1 - time, jitter ? 0.008 + (frame++ % 17) * 0.001 : 1 / 60);
        time += dt;
        dampTracking(state, time, 7, dt);
      }
      expect(state.value).toBeCloseTo(1 - 2 / 7 + (2 / 7 + 1) * Math.exp(-7), 10);
      expect(state.velocity).toBeCloseTo(1 - 8 * Math.exp(-7), 10);
    }
  });
});

describe("impact camera filters", () => {
  it("unwraps heading and bounds angular speed through reversals and near-zero slip", () => {
    const rig = new FollowRig();
    rig.input.yaw = Math.PI - 0.01;
    rig.step(0, true);
    for (let frame = 0; frame < 400; frame++) {
      const dt = 0.008 + frame % 18 * 0.001;
      const previous = rig.heading.value;
      rig.input.yaw = frame < 100 ? -Math.PI + 0.01 : frame < 200 ? 0 : 3.5;
      rig.input.speed = frame < 200 ? 60 : frame < 300 ? 0.1 : -20;
      rig.input.slip = frame % 2 ? Math.PI : -Math.PI;
      rig.step(dt, false);
      expect(Math.abs(rig.heading.value - previous)).toBeLessThanOrEqual(CAMERA_ANGULAR_SPEED * dt + 1e-12);
      expect(Math.abs(rig.heading.velocity)).toBeLessThanOrEqual(CAMERA_ANGULAR_SPEED);
      expect(Number.isFinite(rig.position.x)).toBe(true);
    }
  });

  it("blends useful forward slip while rejecting low-speed, reverse and opposed velocity", () => {
    const rig = new FollowRig();
    for (const [speed, slip, expected] of [[4.9, 0.5, 0], [-20, 0.5, 0], [30, 2, 0], [30, 0.5, 0.275]]) {
      rig.input.speed = speed;
      rig.input.slip = slip;
      rig.step(0, true);
      expect(rig.heading.value).toBeCloseTo(expected, 10);
    }
  });

  it("holds obstruction distance across missed samples, then releases slowly without oscillation", () => {
    for (const hz of [40, 60, 120]) {
      const obstruction = new CameraObstruction();
      obstruction.step(12, 12, 0, true);
      let previous = 12, direction = 0, changes = 0;
      for (let frame = 0; frame < hz * 3; frame++) {
        const clear = frame < hz * 2 && frame % 3 !== 0 ? 5 : 12;
        const distance = obstruction.step(clear, 12, 1 / hz, false);
        expect(distance).toBeLessThanOrEqual(clear);
        const delta = distance - previous;
        if (Math.abs(delta) > 1e-5) {
          const sign = Math.sign(delta);
          if (direction && sign !== direction) changes++;
          direction = sign;
        }
        previous = distance;
      }
      expect(changes).toBe(1);
      expect(previous).toBeGreaterThan(10);
      expect(previous).toBeLessThan(12);
    }
  });

  it("matches impact heading recovery across frame rates", () => {
    const values: number[] = [];
    for (const hz of [40, 60, 120, 240]) {
      const heading = { value: 0, velocity: 0, previousTarget: 0 };
      for (let i = 0; i < hz; i++) dampCameraAngle(heading, 2.8, 7, 1 / hz);
      values.push(heading.value);
    }
    expect(Math.max(...values) - Math.min(...values)).toBeLessThan(0.04);
  });
});
