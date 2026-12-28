/** A thumb or key builds lock gradually; reversing and letting go unwind it sooner. */
export function filterSteering(current: number, target: number, speedMs: number, dt: number): number {
  const want = Math.max(-1, Math.min(1, target));
  const speed = Math.abs(speedMs);
  const unwind = 8 + Math.min(2, speed / 30);
  const turn = 4.9 / (1 + speed / 55);
  const time = Math.max(0, Math.min(0.1, dt));
  // Spend only the time up to centre at the faster rate, even on a long frame.
  if (want * current < 0 && time * unwind >= Math.abs(current)) {
    return Math.sign(want) * Math.min(Math.abs(want), (time - Math.abs(current) / unwind) * turn);
  }
  const step = time * (want * current < 0 || Math.abs(want) < Math.abs(current) ? unwind : turn);
  return current + Math.max(-step, Math.min(step, want - current));
}

/** Sliding a held steering pad down eases its pressure, up restores full lock. */
export function steeringPressure(startY: number, y: number, height: number): number {
  return Math.max(0, Math.min(1, 1 - (y - startY) / Math.max(1, height)));
}
