/** Runs small, resumable pieces without starting another after the deadline. */
export function runSlice(work: Iterator<unknown>, budgetMs: number, now = () => performance.now()): boolean {
  const end = now() + Math.max(0, budgetMs);
  while (now() < end) {
    if (work.next().done) return true;
  }
  return false;
}

export const SCENERY_CELL = 20;
export const SCENERY_LOOKAHEAD = 24;

/** Conservative bands include the cell's corners and the next buffer refresh. */
export function sceneryBand(distance: number, start: number, end: number): { near: boolean; far: boolean } {
  const margin = SCENERY_CELL / Math.SQRT2 + SCENERY_LOOKAHEAD;
  return { near: distance <= end + margin, far: distance >= start - margin };
}
