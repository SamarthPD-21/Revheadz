import { describe, expect, it } from "vitest";
import { loadView } from "../components/cruise/loadProgress";

describe("cruise loading progress", () => {
  it("starts empty on the road", () => {
    expect(loadView({ road: 0, model: 0, sound: 0 })).toEqual({ share: 0, stage: "Laying the road" });
  });

  it("names the next thing still loading", () => {
    expect(loadView({ road: 1, model: 0.4, sound: 1 }).stage).toBe("Bringing the car out");
    expect(loadView({ road: 1, model: 1, sound: 0.5 }).stage).toBe("Loading the engine sounds");
    expect(loadView({ road: 1, model: 1, sound: 1 })).toEqual({ share: 1, stage: "Almost ready" });
  });

  it("keeps the bar between 0 and 1 whatever it is fed", () => {
    const { share } = loadView({ road: 2, model: Number.NaN, sound: -1 });
    expect(share).toBeGreaterThanOrEqual(0);
    expect(share).toBeLessThanOrEqual(1);
  });

  it("weights the road most", () => {
    expect(loadView({ road: 1, model: 0, sound: 0 }).share).toBeGreaterThan(loadView({ road: 0, model: 1, sound: 0 }).share);
  });
});
