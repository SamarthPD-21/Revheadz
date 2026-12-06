import { expect, it } from "vitest";
import { filterSteering, steeringPressure } from "../lib/input/steering";

it("ramps gently at speed and returns faster than it turns in", () => {
  const slow = filterSteering(0, 1, 5, 0.1);
  const fast = filterSteering(0, 1, 60, 0.1);
  expect(fast).toBeGreaterThan(0.1);
  expect(fast).toBeLessThan(slow);
  expect(filterSteering(fast, 0, 60, 0.1)).toBe(0);
  expect(filterSteering(0.4, -1, 60, 0.1)).toBeLessThan(0);
});

it("holds analog values and gives the same ramp at phone and desktop frame rates", () => {
  const turn = (hz: number, seconds = 1) => {
    let value = 0;
    for (let i = 0; i < hz * seconds; i++) value = filterSteering(value, 0.65, 40, 1 / hz);
    return value;
  };
  expect(turn(30, 0.2)).toBeCloseTo(turn(120, 0.2), 8);
  expect(turn(30, 0.2)).toBeLessThan(0.65);
  expect(turn(60)).toBe(0.65);
  expect(filterSteering(0, 1, 20, 0)).toBe(0);
  expect(steeringPressure(100, 140, 80)).toBe(0.5);
  expect(steeringPressure(100, 250, 80)).toBe(0);
  expect(steeringPressure(100, 50, 80)).toBe(1);
});
