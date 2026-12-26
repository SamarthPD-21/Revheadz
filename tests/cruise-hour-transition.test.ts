import { describe, expect, it } from "vitest";
import { easeHour, hourArc } from "../lib/cruise/hourTransition";
import { sunElevation } from "../components/cruise/atmosphere";
import { createGrade, resolveGrade } from "../lib/cruise/colorGrade";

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
  it("moves the colour grade smoothly while a jump from dusk to dawn eases across midnight", () => {
    const grade = createGrade();
    const at = (elapsed: number) => {
      const elevation = sunElevation(easeHour(19, 7, elapsed), "summer");
      resolveGrade(grade, { elevation, cloud: 0, haze: 0, wet: 0, rain: 0, winter: 0 });
      return [grade.exposure, grade.saturation, grade.shadow.b, grade.highlight.r];
    };
    let last = at(0);
    for (let elapsed = 1 / 60; elapsed <= 2; elapsed += 1 / 60) {
      const next = at(elapsed);
      next.forEach((v, i) => expect(Math.abs(v - last[i])).toBeLessThan(0.03));
      last = next;
    }
  });
});
