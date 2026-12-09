export const SEASONS = ["spring", "summer", "autumn", "winter"] as const;
export type Season = typeof SEASONS[number];

/** A season lasts half an hour of driving; pausing the drive pauses the year. */
export function drivingSeason(start: Season, seconds: number, cycle: boolean): Season {
  return SEASONS[(SEASONS.indexOf(start) + (cycle ? Math.floor(Math.max(0, seconds) / 1800) : 0)) % 4];
}

/** Packed snow varies along the road, with a little more bite for loose-surface tyres. */
export function winterGrip(offRoad: number, road: boolean, x: number, z = x): number {
  const suitability = Math.min(1, Math.max(0, offRoad));
  const t = Math.min(1, Math.max(0, (Math.sin(x * 0.11) * Math.sin(z * 0.037) + 0.4) / 1.2));
  const patch = t * t * (3 - 2 * t);
  return road ? 0.28 + 0.16 * suitability + 0.1 * patch : 0.38 + 0.12 * suitability;
}

/** Fresh flakes build a thin layer over the packed winter surface over several minutes. */
export function freshSnow(cover: number, snowfall: number, dt: number): number {
  return Math.min(0.18, Math.max(0, cover) + Math.max(0, Math.min(1, snowfall)) * Math.max(0, dt) / 1800);
}

export function snowfallGrip(cover: number): number {
  return 1 - Math.max(0, Math.min(0.18, cover)) * 0.35;
}
