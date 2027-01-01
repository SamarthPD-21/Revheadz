import { describe, expect, it } from "vitest";
import { redLightCall } from "../lib/drag/race";

const clean = { redLight: false, reactionMs: 200 };
const red = (ms: number) => ({ redLight: true, reactionMs: ms });

describe("what a red light is called", () => {
  it("says nothing when both waited for the green", () => {
    expect(redLightCall(clean, clean, "Sam")).toBeNull();
  });

  it("blames whoever jumped when only one did", () => {
    expect(redLightCall(red(-100), clean, "Sam")).toEqual({ headline: "Red light! You jumped the start.", detail: "You left before the green.", banner: "You jumped the green" });
    expect(redLightCall(clean, red(-100), "Sam")).toEqual({ headline: "Sam red-lit. You win.", detail: "Sam left before the green.", banner: "They red-lit" });
  });

  it("names who jumped first when both did", () => {
    expect(redLightCall(red(-483), red(-1066), "Sam")).toEqual({ headline: "Sam jumped first. You win.", detail: "You both left before the green, Sam first.", banner: "They jumped first" });
    expect(redLightCall(red(-900), red(-200), "Sam")).toEqual({ headline: "Red light! You jumped first.", detail: "You both left before the green, you first.", banner: "You jumped first" });
    expect(redLightCall(red(-300), red(-300), "Sam")?.headline).toBe("You both jumped together. Dead heat!");
  });
});
