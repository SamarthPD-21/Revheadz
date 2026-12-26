import { hash2, mulberry32 } from "./noise";
import { ROAD_HALF, WATER_Y, bankOf, rightOf, type RoadPoint } from "./road";

export type RoadsideFamily = "stones" | "grates" | "markers";

export interface RoadsideCandidate {
  s: number;
  side: 1 | -1;
  family: RoadsideFamily;
  /** Out from the road's half width, m. */
  offset: number;
  scale: number;
  tone: number;
  /** Two further draws in -1..1, for turning and leaning. */
  turn: number;
  lean: number;
}

export interface RoadsideProp {
  family: RoadsideFamily;
  s: number;
  x: number;
  y: number;
  z: number;
  pitch: number;
  yaw: number;
  roll: number;
  /** A turn about the prop's own upright, after it has been laid on the ground. */
  spin: number;
  scale: number;
  height: number;
  color: [number, number, number];
}

/** What placement needs to know about the road and the land beside it. */
export interface RoadsideSite {
  at(s: number): RoadPoint;
  bridge(p: RoadPoint): boolean;
  barrier(s: number, side: 1 | -1): boolean;
  clear(x: number, z: number, radius: number): boolean;
  /** Height of the drawn verge `d` m right of the centre line. */
  ground(p: RoadPoint, d: number): number;
  terrain(x: number, z: number): number;
}

/** How far out the decoration is drawn at each detail tier, m. */
export const DECOR_RADIUS = [0, 100, 180, 250];
/** The first detail tier that draws each family. */
export const FAMILY_TIER: Record<RoadsideFamily, number> = { stones: 1, grates: 2, markers: 3 };
/** Beyond this the simpler shapes are drawn, m. */
export const SIMPLE_BEYOND = 80;
export const decorTier = (ring: number): number => ring >= 7 ? 3 : ring >= 5 ? 2 : ring >= 4 ? 1 : 0;

interface Family {
  spacing: number;
  jitter: [number, number];
  chance: number;
  offset: [number, number];
  scale: [number, number];
  radius: number;
  /** The furthest the drawn shape reaches from its centre at its largest, m. */
  footprint: number;
}

const FAMILY: Record<RoadsideFamily, Family> = {
  stones: { spacing: 26, jitter: [0.1, 0.9], chance: 0.55, offset: [2.9, 3.6], scale: [0.75, 1.15], radius: 0.7, footprint: 0.6 },
  grates: { spacing: 40, jitter: [0.15, 0.85], chance: 0.6, offset: [2.6, 2.7], scale: [0.92, 1.05], radius: 0.45, footprint: 0.48 },
  markers: { spacing: 50, jitter: [0.24, 0.76], chance: 0.5, offset: [2.45, 2.65], scale: [0.72, 0.9], radius: 0.15, footprint: 0.1 },
};
export const ROADSIDE_FAMILIES = Object.keys(FAMILY) as RoadsideFamily[];

/** The most of one family a stretch this long can hold, both sides together. */
export const familyCapacity = (family: RoadsideFamily, length: number): number => 2 * (Math.ceil(length / FAMILY[family].spacing) + 1);

/** One family on one side for stations `from` up to (not including) `to`: fixed by the seed and the station alone. */
export function roadsideCandidates(seed: number, from: number, to: number, family: RoadsideFamily, side: 1 | -1): RoadsideCandidate[] {
  const { spacing, jitter, chance, offset, scale } = FAMILY[family];
  const salt = ROADSIDE_FAMILIES.indexOf(family) * 2 + (side === 1 ? 1 : 0) + 101;
  const out: RoadsideCandidate[] = [];
  for (let cell = Math.floor(from / spacing); cell * spacing < to; cell++) {
    const random = mulberry32(hash2(cell, salt, seed));
    if (random() >= chance) continue;
    const s = (cell + jitter[0] + random() * (jitter[1] - jitter[0])) * spacing;
    if (s < from || s >= to) continue;
    out.push({
      s, side, family,
      offset: offset[0] + random() * (offset[1] - offset[0]),
      scale: scale[0] + random() * (scale[1] - scale[0]),
      tone: random(),
      turn: random() * 2 - 1,
      lean: random() * 2 - 1,
    });
  }
  return out;
}

/** How bright an existing post or pole stands after its years by the road. */
export const weathering = (seed: number, s: number, side: 1 | -1): number =>
  0.72 + 0.28 * (hash2(Math.round(s), side + 211, seed) / 4294967296);

const fromMultiple = (s: number, every: number) => Math.abs(s - Math.round(s / every) * every);

/** Posts, kilometre signs, gantries and chevron boards keep their ground to themselves. */
function occupied(site: RoadsideSite, c: RoadsideCandidate, half: number): boolean {
  const { s, side, family } = c;
  if (fromMultiple(s, 50) < (family === "markers" ? 10 : 2)) return true;
  if (s > 500 && fromMultiple(s, 1200) < 5 && half >= 7.5) return true;
  if (s > 500 && side === 1 && fromMultiple(s, 1000) < 5) return true;
  if (family === "grates") return false;
  for (const near of [s - 8, s, s + 8]) {
    const k = site.at(near).curvature;
    if (Math.abs(k) >= 1 / 135 && side === (k > 0 ? -1 : 1)) return true;
  }
  return false;
}

/** The gap left between two families' shapes; it also covers the inside of a bend drawing them closer. */
const FAMILY_GAP = 0.15;

/**
 * Whether an earlier family in the list has claimed this ground. Only earlier ones count, so raising
 * the tier never moves what was already there, and candidates come by absolute station, so a chunk
 * sees its neighbours' claims as its own.
 */
function crowded(seed: number, c: RoadsideCandidate): boolean {
  for (const family of ROADSIDE_FAMILIES) {
    if (family === c.family) return false;
    const reach = FAMILY[family].footprint + FAMILY[c.family].footprint + FAMILY_GAP;
    for (const other of roadsideCandidates(seed, c.s - reach, c.s + reach, family, c.side)) {
      if (Math.hypot(other.s - c.s, other.offset - c.offset) < reach) return true;
    }
  }
  return false;
}

function standing(seed: number, site: RoadsideSite, c: RoadsideCandidate): RoadsideProp | null {
  const { s, side, family } = c;
  if (crowded(seed, c)) return null;
  const p = site.at(s);
  const half = p.halfWidth ?? ROAD_HALF;
  if (family === "grates" && side * (p.bank ?? bankOf(p.curvature)) < -0.008) return null;
  if (site.barrier(s - 4, side) || site.barrier(s, side) || site.barrier(s + 4, side)) return null;
  if (site.bridge(p) || site.bridge(site.at(s - 8)) || site.bridge(site.at(s + 8))) return null;
  if (occupied(site, c, half)) return null;
  const d = side * (half + c.offset);
  const [rx, rz] = rightOf(p.heading);
  const x = p.x + rx * d, z = p.z + rz * d;
  if (!site.clear(x, z, FAMILY[family].radius)) return null;
  const y = site.ground(p, d);
  if (y < WATER_Y + 0.5) return null;
  const beyond = side * (half + 10);
  const rise = site.terrain(p.x + rx * beyond, p.z + rz * beyond) - p.y;
  if (rise > 1.8 || rise < -3) return null;
  const across = site.ground(p, d - 0.5) - site.ground(p, d + 0.5);
  if (Math.abs(across) > 0.6) return null;
  const marker = family === "markers";
  const tone = c.tone;
  const shade = weathering(seed, s, side);
  return {
    family, s, x, z,
    y: y - (family === "grates" ? 0.005 : 0.03),
    pitch: marker ? c.lean * 0.06 : -Math.atan(p.grade),
    yaw: Math.PI / 2 - p.heading,
    roll: marker ? c.turn * 0.06 : Math.atan(across),
    spin: family === "stones" ? c.turn * Math.PI : family === "grates" ? c.turn * 0.03 : c.turn * 0.25,
    scale: marker ? 1 : c.scale,
    height: marker ? c.scale : c.scale * (family === "stones" ? 0.8 + tone * 0.35 : 1),
    color: marker ? [shade * 0.82, shade * 0.74, shade * 0.62]
      : family === "stones" ? [0.78 + tone * 0.3, 0.76 + tone * 0.29, 0.72 + tone * 0.28]
      : [0.8 + tone * 0.2, 0.78 + tone * 0.18, 0.75 + tone * 0.17],
  };
}

/** The props of the families `tier` draws for a stretch, in station order, yielding between candidates. */
export function* roadsideSteps(seed: number, from: number, to: number, site: RoadsideSite, tier = DECOR_RADIUS.length - 1): Generator<void, RoadsideProp[]> {
  const candidates: RoadsideCandidate[] = [];
  for (const family of ROADSIDE_FAMILIES) if (tier >= FAMILY_TIER[family]) for (const side of [-1, 1] as const) candidates.push(...roadsideCandidates(seed, from, to, family, side));
  candidates.sort((a, b) => a.s - b.s);
  const props: RoadsideProp[] = [];
  for (const candidate of candidates) {
    const prop = standing(seed, site, candidate);
    if (prop) props.push(prop);
    yield;
  }
  return props;
}
