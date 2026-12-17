/** Game hours per real second when the day is going by (a day in 24 minutes). */
export const HOURS_PER_S = 1 / 60;

/** The signed, shorter turn round a 24-hour clock. */
export function hourArc(from: number, to: number): number {
  return ((to - from + 12) % 24 + 24) % 24 - 12;
}

/** Ease between hours in two seconds, crossing midnight by the shorter route. */
export function easeHour(from: number, to: number, elapsed: number, duration = 2): number {
  const t = Math.max(0, Math.min(1, elapsed / duration));
  const eased = t * t * (3 - 2 * t);
  return ((from + hourArc(from, to) * eased) % 24 + 24) % 24;
}
