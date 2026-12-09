import { smoothstep } from "./noise";
import { rightOf, sectionDrop, surfaceY, type RoadPoint } from "./road";

export const VERGE_TOE = 12;
export const VERGE_LIP = 3.4;

export const bridgeAt = (p: RoadPoint, hills: (x: number, z: number) => number): boolean => p.y - hills(p.x, p.z) > 12;

export const abutmentBlend = (clearance: number): number => smoothstep(8, 12, clearance);

export function vergeSection(p: RoadPoint, side: 1 | -1, ground: (x: number, z: number) => number, bridge: boolean | number = false): [number, number][] {
  const half = p.halfWidth!;
  const [rx, rz] = rightOf(p.heading);
  const deck = bridge === true;
  const blend = deck ? 1 : Number(bridge);
  const lip = side * (half + VERGE_LIP);
  const toe = lip + side * (VERGE_TOE - VERGE_LIP) * (1 - blend);
  const top = surfaceY(p, lip) - 0.22;
  const base = ground(p.x + rx * toe, p.z + rz * toe) - 0.08;
  const section: [number, number][] = [
    [side * (half + 1.8), surfaceY(p, side * (half + 1.8)) + sectionDrop(half + 1.8, half)],
    [lip, top],
  ];
  if (deck) return [...section, [lip, top - 0.68]];
  for (let i = 1; i <= 6; i++) {
    const t = i / 6;
    const round = t * t * (3 - 2 * t);
    section.push([
      lip + (toe - lip) * t,
      top + (base - top) * round,
    ]);
  }
  return section;
}

export function vergeHeight(section: [number, number][], d: number): number {
  const a = Math.abs(d);
  for (let i = 1; i < section.length; i++) {
    const [d0, y0] = section[i - 1], [d1, y1] = section[i];
    if (a <= Math.abs(d1)) return Math.abs(d1) === Math.abs(d0) ? y1 : y0 + (y1 - y0) * (a - Math.abs(d0)) / (Math.abs(d1) - Math.abs(d0));
  }
  return section[section.length - 1][1];
}
