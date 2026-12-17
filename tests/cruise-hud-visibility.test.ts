import { describe, expect, it } from "vitest";
import {
  CLUSTER_HOLD_MS,
  CLUSTER_WARNING_HOLD_MS,
  clusterHoldUntil,
  clusterIdleEligible,
  clusterInputHeld,
  clusterWarning,
  type ClusterSample,
} from "../components/cruise/CruiseView";

function sample(overrides: Partial<ClusterSample> = {}): ClusterSample {
  return {
    running: true, throttle: 0, brake: 0, speedKmh: 0, rpm: 900, limiterRpm: 7000,
    slide: 0, wheelspin: 0, locked: false, stability: false, ...overrides,
  };
}

describe("cluster idle eligibility", () => {
  it("may dim when parked with no input", () => {
    const until = clusterHoldUntil(10_000, 0, sample());
    expect(clusterIdleEligible(10_000, until)).toBe(true);
  });

  it("may dim when parked with the engine off even if pedals read non-zero", () => {
    const until = clusterHoldUntil(10_000, 0, sample({ running: false, speedKmh: 0, throttle: 1, brake: 1 }));
    expect(clusterIdleEligible(10_000, until)).toBe(true);
  });

  it.each([40, -40])("stays readable while coasting at %i km/h with the engine off", (speedKmh) => {
    const coasting = sample({ running: false, speedKmh });
    let until = 0;
    for (let t = 0; t <= 8000; t += 16) {
      until = clusterHoldUntil(t, until, coasting);
      expect(clusterIdleEligible(t, until)).toBe(false);
    }
  });

  it("stays readable while coasting with the engine off even if pedals read non-zero", () => {
    const coasting = sample({ running: false, speedKmh: 40, throttle: 1, brake: 1 });
    let until = 0;
    for (let t = 0; t <= 8000; t += 16) {
      until = clusterHoldUntil(t, until, coasting);
      expect(clusterIdleEligible(t, until)).toBe(false);
    }
  });

  it("dims only after the hold runs out once input stops", () => {
    const until = clusterHoldUntil(1000, 0, sample({ throttle: 1 }));
    expect(clusterIdleEligible(1000 + CLUSTER_HOLD_MS - 1, until)).toBe(false);
    expect(clusterIdleEligible(1000 + CLUSTER_HOLD_MS, until)).toBe(true);
  });
});

describe("sustained input", () => {
  it("stays readable while an accelerator is held for longer than five seconds", () => {
    let until = 0;
    for (let t = 0; t <= 8000; t += 16) {
      until = clusterHoldUntil(t, until, sample({ throttle: 0.6 }));
      expect(clusterIdleEligible(t, until)).toBe(false);
    }
  });

  it("counts throttle, brake and rolling speed as driving", () => {
    expect(clusterInputHeld(sample({ throttle: 0.2 }))).toBe(true);
    expect(clusterInputHeld(sample({ brake: 0.2 }))).toBe(true);
    expect(clusterInputHeld(sample({ speedKmh: 60 }))).toBe(true);
    expect(clusterInputHeld(sample())).toBe(false);
  });

  it("never moves the deadline backwards", () => {
    expect(clusterHoldUntil(100, 99_999, sample({ throttle: 1 }))).toBe(99_999);
  });
});

describe("warning overrides", () => {
  it.each([
    ["a slide", { slide: 0.6 }],
    ["wheelspin", { wheelspin: 0.5 }],
    ["locked wheels", { locked: true }],
    ["stability control", { stability: true }],
    ["the limiter", { rpm: 7000 }],
  ])("restores visibility on %s", (_name, extra) => {
    const s = sample(extra);
    expect(clusterWarning(s)).toBe(true);
    const until = clusterHoldUntil(50_000, 0, s);
    expect(clusterIdleEligible(50_000, until)).toBe(false);
    expect(clusterIdleEligible(50_000 + CLUSTER_WARNING_HOLD_MS, until)).toBe(true);
  });

  it("restores visibility on an impact or limiter event even when parked", () => {
    const until = clusterHoldUntil(20_000, 0, sample(), true);
    expect(clusterIdleEligible(20_000, until)).toBe(false);
  });

  it("is quiet during normal driving", () => {
    expect(clusterWarning(sample({ throttle: 1, speedKmh: 80, rpm: 4000 }))).toBe(false);
  });
});
