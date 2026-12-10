import { describe, expect, it } from "vitest";
import { CameraSpring, cameraClearFraction, cameraFloor, cameraShake, cameraSpeedFov, dampCritical, filmDuration, filmShot, orbitRecentering } from "../lib/cruise/camera";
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

  it("widens gently with speed, capped at ten degrees", () => {
    expect(cameraSpeedFov(0)).toBe(0);
    expect(cameraSpeedFov(40)).toBe(5);
    expect(cameraSpeedFov(250 / 3.6)).toBeLessThan(10);
    expect(cameraSpeedFov(200)).toBe(10);
    expect(cameraSpeedFov(-200)).toBe(10);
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
    expect(filmShot(0.01, false, 0)).toBe("helicopter");
    expect(filmShot(0, true, 0)).toBe("helicopter");
  });

  it("preserves saved values, maps old labels and defaults unknown values", () => {
    for (const value of ["chase", "far", "hood", "drone", "cinematic"] as const) expect(cameraModeOf(value)).toBe(value);
    expect(cameraModeOf("Bonnet")).toBe("hood");
    expect(cameraModeOf("Film")).toBe("cinematic");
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
