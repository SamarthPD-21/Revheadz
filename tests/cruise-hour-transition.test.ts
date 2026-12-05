import { describe, expect, it } from "vitest";
import { easeHour, hourArc } from "../lib/cruise/hourTransition";

describe("time of day transitions", () => {
  it("takes the shorter route across midnight in either direction", () => {
    expect(hourArc(23, 1)).toBe(2);
    expect(hourArc(1, 23)).toBe(-2);
    expect(easeHour(23, 1, 1)).toBe(0);
    expect(easeHour(1, 23, 1)).toBe(0);
  });
  it("starts and finishes exactly, clamping elapsed time", () => {
    expect(easeHour(12.5, 23, -1)).toBe(12.5);
    expect(easeHour(12.5, 23, 0)).toBe(12.5);
    expect(easeHour(12.5, 23, 2)).toBe(23);
    expect(easeHour(12.5, 23, 3)).toBe(23);
  });
  it("eases at both ends and stays continuous when retargeted", () => {
    expect(easeHour(10, 18, 0.5)).toBe(11.25);
    expect(easeHour(10, 18, 1.5)).toBe(16.75);
    const shown = easeHour(10, 18, 0.7);
    expect(easeHour(shown, 6.5, 0)).toBeCloseTo(shown);
    expect(hourArc(12, 12.001)).toBeCloseTo(0.001);
  });
});
