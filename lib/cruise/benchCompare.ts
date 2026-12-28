/** One captured run, reduced to what two revisions are compared on. Kept free of imports so the bench script can load it. */
export interface RunSummary {
  /** Median frame interval, ms. */
  p50: number;
  /** Share of frames over 33 ms. */
  longShare: number;
  /** Null where the GPU cannot be timed. */
  gpuP95: number | null;
  /** Pixels drawn a frame (median). */
  pixels: number;
  /** Resident planting (median): rows grown, before any culling. Kept as the comparison count. */
  plants: number;
  /** Plants resident in the loaded world, when reported apart from what is submitted. */
  residentPlants?: number;
  /** Plants actually submitted to the draw, after culling and capacity. */
  submittedPlants?: number;
}

/** Worse than this is a regression: share of median throughput, GPU ms, and share of long frames. */
export const REGRESSION = { throughput: 0.02, gpuP95Ms: 0.3, longShare: 0.005 };

export type Failure = "missing" | "throughput" | "gpu" | "longFrames" | "resolution" | "plants";

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Compares the medians of repeated runs of one route and preset. */
export function compareRuns(before: readonly RunSummary[], after: readonly RunSummary[]) {
  const failures: Failure[] = [];
  if (!before.length || !after.length) return { pass: false, gpu: "unverified" as const, failures: ["missing"] as Failure[], throughput: null, gpuP95Ms: null };
  const of = (runs: readonly RunSummary[], key: "p50" | "longShare" | "pixels" | "plants") => median(runs.map((r) => r[key]));
  const resident = (runs: readonly RunSummary[]) => median(runs.map((r) => r.residentPlants ?? r.plants));
  const timed = (runs: readonly RunSummary[]) => runs.flatMap((r) => (r.gpuP95 === null ? [] : [r.gpuP95]));
  const [was, now] = [timed(before), timed(after)];
  const throughput = of(before, "p50") / of(after, "p50") - 1;
  const gpuP95Ms = was.length && now.length ? median(now) - median(was) : null;
  if (throughput < -REGRESSION.throughput) failures.push("throughput");
  if (gpuP95Ms !== null && gpuP95Ms > REGRESSION.gpuP95Ms) failures.push("gpu");
  if (of(after, "longShare") - of(before, "longShare") > REGRESSION.longShare) failures.push("longFrames");
  if (of(after, "pixels") < of(before, "pixels")) failures.push("resolution");
  if (resident(after) < resident(before) * 0.999) failures.push("plants");
  return { pass: failures.length === 0, gpu: gpuP95Ms === null ? ("unverified" as const) : ("measured" as const), failures, throughput, gpuP95Ms };
}
