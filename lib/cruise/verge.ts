import { rightOf, sectionDrop, surfaceY, type RoadPoint } from "./road";

export const VERGE_TOE = 12;
export const VERGE_LIP = 3.4;

export const bridgeAt = (p: RoadPoint, hills: (x: number, z: number) => number): boolean => p.y - hills(p.x, p.z) > 12;

export function vergeSection(p: RoadPoint, side: 1 | -1, ground: (x: number, z: number) => number, bridge = false): [number, number][] {
  const half = p.halfWidth!;
  const [rx, rz] = rightOf(p.heading);
  const toe = side * (half + VERGE_TOE);
  const y = ground(p.x + rx * toe, p.z + rz * toe);
  return [
    [side * (half + 1.8), surfaceY(p, side * (half + 1.8)) + sectionDrop(half + 1.8, half)],
    [side * (half + VERGE_LIP), surfaceY(p, side * (half + VERGE_LIP)) - 0.22],
    bridge ? [side * (half + VERGE_LIP), surfaceY(p, side * (half + VERGE_LIP)) - 0.9] : [toe, y - 0.08],
  ];
}

export function vergeHeight(section: [number, number][], d: number): number {
  const a = Math.abs(d);
  for (let i = 1; i < section.length; i++) {
    const [d0, y0] = section[i - 1], [d1, y1] = section[i];
    if (a <= Math.abs(d1)) return y0 + (y1 - y0) * (a - Math.abs(d0)) / (Math.abs(d1) - Math.abs(d0));
  }
  return section[section.length - 1][1];
}
