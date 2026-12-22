import { STEP } from "../sim/Simulation";

/** The longest frame made up for (s): anything beyond it is dropped, so a stall never causes a burst. */
const MAX_FRAME = 0.1;
const MAX_STEPS = Math.round(MAX_FRAME / STEP);
/** A step this close to due (s) counts as due, so rounding never holds one back a frame. */
const TOLERANCE = 1e-9;

/** Turns uneven frame times into whole 1/120 s steps, and says how far the picture is into the next one. */
export class FixedSteps {
  /** Time not yet stepped (s). A hair below zero when a step was taken within the tolerance. */
  private left = 0;
  private taken = 0;

  /** The left-over share of a step, 0 to 1: how far to blend from the last step to the next. */
  get alpha(): number {
    return Math.min(1, Math.max(0, this.left / STEP));
  }

  /** Steps given out since the start or the last reset. */
  get count(): number {
    return this.taken;
  }

  /** Adds a frame's time (s) and returns how many whole steps are due. */
  advance(dt: number): number {
    if (Number.isFinite(dt) && dt > 0) this.left += Math.min(dt, MAX_FRAME);
    const due = Math.min(MAX_STEPS, Math.max(0, Math.floor((this.left + TOLERANCE) / STEP)));
    this.left -= due * STEP;
    this.taken += due;
    return due;
  }

  reset(): void {
    this.left = 0;
    this.taken = 0;
  }
}
