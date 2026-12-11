/** A thumb or key builds lock gradually; reversing and letting go unwind it sooner. */
export function filterSteering(current: number, target: number, speedMs: number, dt: number): number {
  const want = Math.max(-1, Math.min(1, target));
  const returning = want === 0 || (current !== 0 && Math.sign(want) !== Math.sign(current)) || Math.abs(want) < Math.abs(current);
  const rate = returning ? 6 + Math.min(2, Math.abs(speedMs) / 30) : 4.4 / (1 + Math.abs(speedMs) / 55);
  const step = rate * Math.max(0, Math.min(0.1, dt));
  return current + Math.max(-step, Math.min(step, want - current));
}

/** Sliding a held steering pad down eases its pressure, up restores full lock. */
export function steeringPressure(startY: number, y: number, height: number): number {
  return Math.max(0, Math.min(1, 1 - (y - startY) / Math.max(1, height)));
}
