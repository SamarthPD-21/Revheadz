import { describe, expect, it } from "vitest";
import { compareRuns, REGRESSION, type RunSummary } from "../lib/cruise/benchCompare";

const run = (over: Partial<RunSummary> = {}): RunSummary => ({ p50: 16.7, longShare: 0, gpuP95: 8, pixels: 2_073_600, plants: 5000, ...over });
const three = (over: Partial<RunSummary> = {}) => [run(over), run(over), run(over)];

describe("comparing matched benchmark runs", () => {
  it("passes identical runs and reports how far apart they were", () => {
    expect(compareRuns(three(), three())).toEqual({ pass: true, gpu: "measured", failures: [], throughput: 0, gpuP95Ms: 0 });
  });

  it("states the thresholds", () => {
    expect(REGRESSION).toEqual({ throughput: 0.02, gpuP95Ms: 0.3, longShare: 0.005 });
  });

  it("rejects more than 2% less median throughput or 0.3 ms more GPU time", () => {
    expect(compareRuns(three(), three({ p50: 17 })).pass).toBe(true);
    expect(compareRuns(three(), three({ p50: 17.2 })).failures).toEqual(["throughput"]);
    expect(compareRuns(three(), three({ gpuP95: 8.25 })).pass).toBe(true);
    expect(compareRuns(three(), three({ gpuP95: 8.4 })).failures).toEqual(["gpu"]);
  });

  it("takes the median of the repeats, so one noisy run decides nothing", () => {
    expect(compareRuns(three(), [run(), run(), run({ gpuP95: 30, p50: 33, longShare: 0.5 })]).pass).toBe(true);
  });

  it("rejects more long frames, fewer drawn pixels or thinner planting", () => {
    expect(compareRuns(three(), three({ longShare: 0.02 })).failures).toEqual(["longFrames"]);
    expect(compareRuns(three(), three({ pixels: 1_000_000 })).failures).toEqual(["resolution"]);
    expect(compareRuns(three(), three({ plants: 4000 })).failures).toEqual(["plants"]);
  });

  it("calls GPU time unverified, not passed, where it cannot be timed", () => {
    expect(compareRuns(three({ gpuP95: null }), three())).toMatchObject({ gpu: "unverified", gpuP95Ms: null, failures: [] });
    expect(compareRuns(three(), [])).toMatchObject({ pass: false, failures: ["missing"] });
    expect(compareRuns(three(), three({ gpuP95: null }))).toMatchObject({ gpu: "unverified", gpuP95Ms: null, failures: [] });
  });

  it("compares resident planting, so successful culling does not fail the density check", () => {
    const before = three({ plants: 5000, residentPlants: 5200, submittedPlants: 5000 });
    const culled = three({ plants: 4100, residentPlants: 5200, submittedPlants: 4100 });
    expect(compareRuns(before, culled)).toMatchObject({ pass: true, failures: [] });
    const thinner = three({ plants: 4100, residentPlants: 4100, submittedPlants: 4100 });
    expect(compareRuns(before, thinner).failures).toEqual(["plants"]);
  });
});
