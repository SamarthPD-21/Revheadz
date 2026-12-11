import type { SimState } from "../sim/types";

export function instrumentSweep(state: SimState): number {
  if (state.ignition !== "cranking") return 0;
  const p = Math.max(0, Math.min(1, state.startProgress ?? 0));
  const triangle = p < 0.45 ? p / 0.45 : (1 - p) / 0.55;
  return triangle * triangle * (3 - 2 * triangle);
}

export function revBarFlash(rpm: number, redline: number, limiter: boolean, time: number): boolean {
  return (limiter || rpm >= redline * 0.97) && Math.sin(time * 30) > 0;
}
