import { smoothstep } from "./noise";

export const SCENERY_VIEWS = 8;
export const SCENERY_FADE = 160;
export const SCENERY_THINNING = 0.65 / 160;

export function impostorViews(angle: number): [number, number, number] {
  const frame = ((angle / (Math.PI * 2) * SCENERY_VIEWS) % SCENERY_VIEWS + SCENERY_VIEWS) % SCENERY_VIEWS;
  const first = Math.floor(frame);
  return [first, (first + 1) % SCENERY_VIEWS, frame - first];
}

export function sceneryDensity(distance: number, reach: number): number {
  return (1 - smoothstep(reach - SCENERY_FADE, reach, distance)) / Math.max(1, distance * SCENERY_THINNING);
}
