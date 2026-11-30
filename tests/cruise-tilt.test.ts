import { describe, expect, it } from "vitest";
import { landscapeAngle, normalAngle, tiltToSteer, upFromOrientation, type Up } from "../components/cruise/tiltSteer";

const RAD = Math.PI / 180;

/**
 * Which way is up for a phone held at `screenAngle`, screen leaning back towards the face by
 * `lean` degrees, then turned clockwise like a wheel (as the player sees it) by `turn` degrees.
 */
function held(screenAngle: number, turn: number, lean = 40): Up {
  // in screen axes (right, up the screen): up is straight up the screen, rotated by the turn
  const r = Math.sin(-turn * RAD) * Math.cos(lean * RAD);
  const u = Math.cos(turn * RAD) * Math.cos(lean * RAD);
  // screen axes to phone axes: screen right is (cos a, -sin a), screen up is (sin a, cos a)
  const a = screenAngle * RAD;
  return { x: r * Math.cos(a) + u * Math.sin(a), y: -r * Math.sin(a) + u * Math.cos(a) };
}

describe("cruise: tilt steering", () => {
  it("held level, the car goes straight, and a slight crooked hold is ignored", () => {
    for (const angle of [0, 90, 180, 270]) {
      expect(tiltToSteer(held(angle, 0), angle)).toBeCloseTo(0, 6);
      expect(tiltToSteer(held(angle, 2, 0), angle)).toBeCloseTo(0, 6);
    }
  });

  it.each([
    ["portrait", 0],
    ["landscape, top of the phone on the left", 90],
    ["portrait upside down", 180],
    ["landscape, top of the phone on the right", 270],
  ])("turning right steers right and turning left steers left: %s", (_name, angle) => {
    expect(tiltToSteer(held(angle, 12, 0), angle)).toBeGreaterThan(0.3);
    expect(tiltToSteer(held(angle, -12, 0), angle)).toBeLessThan(-0.3);
  });

  it("reaches full lock and goes no further", () => {
    expect(tiltToSteer(held(90, 25, 0), 90)).toBeCloseTo(1, 5);
    expect(tiltToSteer(held(90, 60, 0), 90)).toBe(1);
    expect(tiltToSteer(held(270, -60, 0), 270)).toBe(-1);
  });

  it("steers as hard with the screen leaned back as with it upright", () => {
    for (const angle of [90, 270]) {
      expect(tiltToSteer(held(angle, 25, 40), angle)).toBeCloseTo(1, 5);
      expect(tiltToSteer(held(angle, 12, 50), angle)).toBeCloseTo(tiltToSteer(held(angle, 12, 0), angle), 5);
    }
  });

  it("lying flat on a table, the car goes straight", () => {
    expect(tiltToSteer(upFromOrientation(0, 0), 90)).toBe(0);
    expect(tiltToSteer(upFromOrientation(1, -1), 90)).toBe(0);
  });

  it("takes -90 (older iOS) as 270", () => {
    expect(normalAngle(-90)).toBe(270);
    expect(tiltToSteer(held(270, 12, 0), -90)).toBe(tiltToSteer(held(270, 12, 0), 270));
  });

  it("reads beta and gamma the way both iOS and Android report them", () => {
    // flat on a table, face up
    expect(upFromOrientation(0, 0).y).toBeCloseTo(0, 6);
    // upright in portrait: up is the phone's top
    expect(upFromOrientation(90, 0).y).toBeCloseTo(1, 6);
    // landscape, top on the left, screen facing the player: the right edge points up
    expect(upFromOrientation(0, -90).x).toBeCloseTo(1, 6);
    // ...and turned right like a wheel, the top (on the left) rises, so beta goes positive
    const up = upFromOrientation(12, -90);
    expect(tiltToSteer(up, 90)).toBeGreaterThan(0.3);
  });

  it("goes by which side the phone's top is on when the reported landscape angle is the wrong one", () => {
    const up = held(90, 20);
    expect(landscapeAngle(up, 270)).toBe(90);
    expect(tiltToSteer(up, landscapeAngle(up, 270))).toBeGreaterThan(0.3);
    const flipped = held(270, 20);
    expect(landscapeAngle(flipped, 90)).toBe(270);
    expect(tiltToSteer(flipped, landscapeAngle(flipped, 90))).toBeGreaterThan(0.3);
  });

  it("keeps the reported angle when the phone lies too flat to tell, and in portrait", () => {
    expect(landscapeAngle({ x: 0.1, y: 0 }, 270)).toBe(270);
    expect(landscapeAngle(held(0, 12), 0)).toBe(0);
  });
});
