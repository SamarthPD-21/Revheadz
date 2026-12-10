import { clamp, fbm, gradientNoise, lerp, smoothstep, type Noise2 } from "./noise";
import { HIGHWAY_HALF, MAX_GRADE, Road, WATER_Y, STEP, type RoadPoint, roadHalfAt } from "./road";

export type RGB = [number, number, number];

/** Road lookup reach includes the widest rock cuts and mountain foothills. */
export const WILD_M = 2000;
const RIDGE_BLEND_M = 420;
export const TERRAIN_VERSION = 7;
export const ROAD_MARGIN = 0.3;
export const SHOULDER_M = 1.8;

export const roadsideClearance = (halfWidth: number, radius: number) => halfWidth + SHOULDER_M + ROAD_MARGIN + radius;

export const FILL_SLOPE = Math.tan(28 * Math.PI / 180);
export const ROCK_SLOPE = Math.tan(48 * Math.PI / 180);

function terraceAt(t: number, steps: number): number {
  const level = t * steps;
  return (Math.floor(level) + smoothstep(0.15, 0.85, level % 1)) / steps;
}

export function earthworkHeight(raw: number, floor: number, distance: number, formation: number, rock = false): number {
  const delta = raw - floor;
  const exposure = rock ? smoothstep(12, 28, delta) : 0;
  const benches = rock ? smoothstep(18, 36, delta) : 0;
  const slope = lerp(FILL_SLOPE, ROCK_SLOPE, exposure);
  const width = Math.max(18, Math.abs(delta) * lerp(1.6, 3.3, benches) / slope);
  let t = smoothstep(formation, formation + width, distance);
  if (benches > 0 && t > 0 && t < 1) {
    const steps = Math.max(2, Math.floor(delta / 8));
    const terraced = lerp(terraceAt(t, steps), terraceAt(t, steps + 1), smoothstep(0, 1, delta / 8 - steps));
    t = lerp(t, terraced, benches);
  }
  return lerp(floor, raw, t);
}

// greens closer to real grass than to paint: a little grey and yellow in them
const LUSH: RGB = [0.23, 0.35, 0.15];
const MEADOW: RGB = [0.46, 0.49, 0.25];
/** Drier, sun-bleached patches through the meadows (cut hay, rough grazing). */
const STRAW: RGB = [0.6, 0.55, 0.33];
const DRY: RGB = [0.66, 0.56, 0.32];
const SAND: RGB = [0.78, 0.7, 0.5];
const WET_SAND: RGB = [0.5, 0.44, 0.32];
const ROCK: RGB = [0.4, 0.38, 0.36];
const SNOW: RGB = [0.93, 0.95, 1];
const VERGE: RGB = [0.36, 0.33, 0.25];

/** What a point of ground is like, for colouring it and planting it. */
export interface Ground {
  y: number;
  color: RGB;
  /** 0-1: how likely a tree is to grow here. */
  trees: number;
  /** 0 lush .. 1 desert. */
  dry: number;
}

/**
 * The world: a road and the land around it, both grown from one seed. Rolling hills
 * everywhere; mountains that rise only away from the road (so it threads valleys between
 * them); lakes and sea wherever the ground falls below WATER_Y. Biomes drift slowly from
 * lush forest through meadow to dry, sandy country.
 */
export class Landscape {
  readonly road: Road;
  private readonly support = new Map<number, number>();
  private readonly supportSamples = new Map<number, number>();
  private readonly nBase: Noise2;
  private readonly nHill: Noise2;
  private readonly nMask: Noise2;
  private readonly nRidge: Noise2;
  private readonly nDry: Noise2;
  private readonly nForest: Noise2;
  private readonly nTint: Noise2;

  constructor(readonly seed: number) {
    this.nBase = gradientNoise(seed + 1);
    this.nHill = gradientNoise(seed + 2);
    this.nMask = gradientNoise(seed + 3);
    this.nRidge = gradientNoise(seed + 4);
    this.nDry = gradientNoise(seed + 5);
    this.nForest = gradientNoise(seed + 6);
    this.nTint = gradientNoise(seed + 7);
    this.road = new Road(seed, (x, z) => this.hills(x, z));
  }

  /** The gentle part of the land: what the road rides on. */
  hills(x: number, z: number): number {
    const basin = smoothstep(0.08, 0.38, this.nMask(x / 4200 + 19, z / 4200 - 31));
    return fbm(this.nBase, x / 1800, z / 1800, 4) * 170 + 68 + fbm(this.nHill, x / 550, z / 550, 3) * 18 - basin * 100;
  }

  /** Mountain ridges (sharp crests from folded noise), only where the slow mask allows. */
  ridge(x: number, z: number): number {
    // (mountains most of the way: the slow mask leaves the odd plain between ranges)
    const mask = smoothstep(-0.12, 0.4, fbm(this.nMask, x / 2400, z / 2400, 3));
    if (mask <= 0) return 0;
    const wx = x / 950 + this.nHill(x / 1700, z / 1700) * 0.8;
    const wz = z / 950 + this.nBase(x / 1500 + 23, z / 1500) * 0.8;
    let ridges = 0, amplitude = 1, frequency = 1, weight = 1;
    for (let octave = 0; octave < 4; octave++) {
      const crest = 1 - Math.abs(this.nRidge(wx * frequency + octave * 17.3, wz * frequency - octave * 9.1));
      const ridge = crest * crest;
      ridges += ridge * amplitude * weight;
      weight = clamp(ridge * 1.6, 0, 1);
      amplitude *= 0.46;
      frequency *= 2.05;
    }
    return ridges * 190 * mask;
  }

  dryness(x: number, z: number): number {
    return smoothstep(-0.35, 0.45, fbm(this.nDry, x / 3200, z / 3200, 2));
  }

  roadsideY(p: RoadPoint, d: number): number {
    return this.naturalHeight(p.x - Math.sin(p.heading) * d, p.z + Math.cos(p.heading) * d, Math.abs(d), p.s ?? 0);
  }

  naturalHeight(x: number, z: number, roadDist: number, roadS: number): number {
    void roadS;
    const wild = smoothstep(45, RIDGE_BLEND_M, roadDist);
    return this.hills(x, z) + this.supportHeight(x, z) + (wild > 0 ? this.ridge(x, z) * wild : 0);
  }

  supportHeight(x: number, z: number): number {
    const ix = Math.floor(x / 128), iz = Math.floor(z / 128);
    const u = x / 128 - ix, v = z / 128 - iz;
    const a = this.supportNode(ix, iz), b = this.supportNode(ix + 1, iz);
    const c = this.supportNode(ix, iz + 1), d = this.supportNode(ix + 1, iz + 1);
    return lerp(lerp(a, b, u), lerp(c, d, u), v);
  }

  private supportNode(ix: number, iz: number): number {
    const key = (ix + 1_000_000) * 2_000_003 + iz + 1_000_000;
    let height = this.support.get(key) ?? 0;
    const from = this.supportSamples.get(key) ?? 0;
    if (from !== this.road.samples) {
      if (this.support.size >= 65536) {
        this.support.clear();
        this.supportSamples.clear();
      }
      height = Math.max(height, this.road.mountainSupport(ix * 128, iz * 128, from));
      this.support.set(key, height);
      this.supportSamples.set(key, this.road.samples);
    }
    return height;
  }

  height(x: number, z: number, roadDist: number, roadY: number, spacing = 4, roadS = 0): number {
    const raw = this.naturalHeight(x, z, roadDist, roadS);
    return this.formedHeight(x, z, raw, roadDist, roadY, spacing);
  }

  private formedHeight(x: number, z: number, raw: number, roadDist: number, roadY: number, spacing: number): number {
    const pad = Math.SQRT2 * spacing;
    const formation = HIGHWAY_HALF + SHOULDER_M + pad;
    const floor = roadY - ROAD_MARGIN - 0.95 - 0.05 * (HIGHWAY_HALF + SHOULDER_M) - MAX_GRADE * pad;
    const rock = raw - floor > 12;
    const detail = this.nTint(x / 19, z / 19) * 0.65 * smoothstep(formation, formation + 12, roadDist);
    const profile = earthworkHeight(raw, floor, roadDist, formation, rock);
    const cutWeight = raw > floor ? smoothstep(0, 1, (raw - profile) / (raw - floor)) : 0;
    const filled = profile + detail * smoothstep(12, 28, raw - floor) * cutWeight;
    return lerp(filled, Math.min(raw, filled), smoothstep(8, 12, roadY - raw));
  }

  ground(x: number, z: number, roadDist: number, roadY: number, spacing = 4, roadS = 0, signedDist = 0): Ground {
    const raw = this.naturalHeight(x, z, roadDist, roadS);
    const pad = Math.SQRT2 * spacing;
    const formation = HIGHWAY_HALF + SHOULDER_M + pad;
    const floor = roadY - ROAD_MARGIN - 0.95 - 0.05 * (HIGHWAY_HALF + SHOULDER_M) - MAX_GRADE * pad;
    const rock = raw - floor > 12;
    const y = this.formedHeight(x, z, raw, roadDist, roadY, spacing);
    const blend = smoothstep(formation, formation + 25, roadDist);
    const e = 2;
    const sx = (this.hills(x + e, z) - this.hills(x - e, z)) / (2 * e);
    const sz = (this.hills(x, z + e) - this.hills(x, z - e)) / (2 * e);
    const across = Math.abs(earthworkHeight(raw, floor, roadDist + e, formation, rock) - earthworkHeight(raw, floor, Math.max(0, roadDist - e), formation, rock)) / (2 * e);
    const slope = Math.max(Math.hypot(sx, sz) * blend, across);
    void signedDist;

    const dry = this.dryness(x, z);
    const tint = fbm(this.nTint, x / 90, z / 90, 2);
    let c: RGB = dry < 0.5 ? mix(LUSH, MEADOW, dry * 2) : mix(MEADOW, DRY, (dry - 0.5) * 2);
    // big, soft-edged patches of drier grass across the green country, like fields seen from a road
    const patch = smoothstep(0.18, 0.5, fbm(this.nTint, x / 420 + 31, z / 420 - 17, 2));
    c = mix(c, STRAW, patch * 0.38 * (1 - dry));
    c = scale(c, 1 + tint * 0.14);
    c = mix(c, ROCK, smoothstep(0.45, 0.95, slope));
    c = mix(c, ROCK, smoothstep(8, 22, raw - floor) * (1 - smoothstep(formation + 8, formation + 30, roadDist)) * 0.5);
    const snowLine = 290 + tint * 45;
    c = mix(c, SNOW, smoothstep(snowLine, snowLine + 25, y) * (1 - smoothstep(0.9, 1.4, slope)));
    // a strip of beach at the water's edge, darker where the water's wet it
    c = mix(c, SAND, 1 - smoothstep(WATER_Y + 0.6, WATER_Y + 1.9, y));
    c = mix(c, WET_SAND, 1 - smoothstep(WATER_Y - 0.2, WATER_Y + 0.5, y));
    c = mix(VERGE, c, smoothstep(HIGHWAY_HALF + 0.5, HIGHWAY_HALF + 5, roadDist));

    const forest = smoothstep(-0.02, 0.28, fbm(this.nForest, x / 520, z / 520, 2));
    const grove = smoothstep(-0.18, 0.32, this.nForest(x / 95 + 17, z / 95 - 43));
    let trees = forest * grove * (1 - dry * 0.85);
    trees *= smoothstep(HIGHWAY_HALF + 4, HIGHWAY_HALF + 9, roadDist); // keep the verge clear
    trees *= 1 - smoothstep(0.6, 1, slope); // nothing clings to cliffs
    trees *= smoothstep(WATER_Y + 2, WATER_Y + 4, y) * (1 - smoothstep(snowLine - 30, snowLine, y));
    return { y, color: c, trees: clamp(trees, 0, 1), dry };
  }
}

const mix = (a: RGB, b: RGB, t: number): RGB => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const scale = (a: RGB, k: number): RGB => [a[0] * k, a[1] * k, a[2] * k];

/**
 * Distances from many points to the road, fast: the road samples near a patch are gathered
 * once, then each point checks coarse blocks and projects onto nearby segments.
 */
export class RoadDistance {
  private coarse: number[] = [];
  private blendSamples: number[] = [];
  private bounds = new Float64Array(0);
  private pts: Float64Array = new Float64Array(0);
  private count = 0;
  /** The road sample the last query found nearest (-1 if there was none). */
  lastIndex = -1;
  lastS = 0;
  lastD = 0;
  halfWidth = HIGHWAY_HALF;

  constructor(private readonly road: Road) {}

  /** Gathers the road near the box (plus `reach` around it). */
  prepare(x0: number, z0: number, x1: number, z1: number, reach: number): void {
    const near = this.road.samplesNear(x0 - reach - STEP, z0 - reach - STEP, x1 + reach + STEP, z1 + reach + STEP);
    const idx = Array.from(new Set(near.flatMap((i) => i + 1 < this.road.samples ? [i, i + 1] : [i]))).sort((a, b) => a - b);
    this.count = idx.length;
    this.pts = new Float64Array(idx.length * 4);
    idx.forEach((i, k) => {
      const [x, y, z] = this.road.sample(i);
      this.pts[k * 4] = x;
      this.pts[k * 4 + 1] = y;
      this.pts[k * 4 + 2] = z;
      this.pts[k * 4 + 3] = i;
    });
    this.blendSamples = [];
    for (let k = 0; k < idx.length; k++) if (idx[k] % 8 === 0) this.blendSamples.push(k);
    this.coarse = [];
    for (let k = 0; k < this.count; k += 8) this.coarse.push(k);
    if (this.count && this.coarse[this.coarse.length - 1] !== this.count - 1) this.coarse.push(this.count - 1);
    this.bounds = new Float64Array(this.coarse.length * 4);
    for (let c = 0; c < this.coarse.length; c++) {
      let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
      for (let k = this.coarse[c]; k <= Math.min(this.count - 1, this.coarse[c] + 8); k++) {
        minX = Math.min(minX, this.pts[k * 4]); maxX = Math.max(maxX, this.pts[k * 4]);
        minZ = Math.min(minZ, this.pts[k * 4 + 2]); maxZ = Math.max(maxZ, this.pts[k * 4 + 2]);
      }
      this.bounds.set([minX, minZ, maxX, maxZ], c * 4);
    }
  }

  /** [distance, road height there] for a point; [Infinity, 0] with no road nearby. */
  query(x: number, z: number, out: [number, number] = [0, 0]): [number, number] {
    const p = this.pts;
    if (!this.count) {
      out[0] = Infinity;
      out[1] = 0;
      this.lastIndex = -1;
      this.lastS = 0;
      this.lastD = 0;
      return out;
    }
    let best = Infinity;
    let bk = 0;
    for (const k of this.coarse) {
      const dx = p[k * 4] - x;
      const dz = p[k * 4 + 2] - z;
      const d = dx * dx + dz * dz;
      if (d < best) {
        best = d;
        bk = k;
      }
    }
    let bestT = 0;
    // Bounds include every segment endpoint, including separate passes through the tile.
    for (let c = 0; c < this.coarse.length; c++) {
      const start = this.coarse[c];
      const b = c * 4;
      const dxBox = Math.max(0, this.bounds[b] - x, x - this.bounds[b + 2]);
      const dzBox = Math.max(0, this.bounds[b + 1] - z, z - this.bounds[b + 3]);
      if (dxBox * dxBox + dzBox * dzBox > best) continue;
      for (let k = start; k < Math.min(this.count - 1, start + 8); k++) {
        if (p[(k + 1) * 4 + 3] !== p[k * 4 + 3] + 1) continue;
        const dx = p[(k + 1) * 4] - p[k * 4];
        const dz = p[(k + 1) * 4 + 2] - p[k * 4 + 2];
        const t = clamp(((x - p[k * 4]) * dx + (z - p[k * 4 + 2]) * dz) / (dx * dx + dz * dz), 0, 1);
        const d = (x - p[k * 4] - t * dx) ** 2 + (z - p[k * 4 + 2] - t * dz) ** 2;
        if (d < best) {
          best = d;
          bk = k;
          bestT = t;
        }
      }
    }
    out[0] = Math.sqrt(best);
    out[1] = lerp(p[bk * 4 + 1], p[(bk + 1) * 4 + 1] ?? p[bk * 4 + 1], bestT);
    const next = Math.min(bk + 1, this.count - 1);
    const dx = p[next * 4] - p[bk * 4], dz = p[next * 4 + 2] - p[bk * 4 + 2];
    this.lastD = ((z - p[bk * 4 + 2]) * dx - (x - p[bk * 4]) * dz) / STEP;
    this.lastS = (p[bk * 4 + 3] + bestT) * STEP;
    this.lastIndex = p[bk * 4 + 3];
    this.halfWidth = roadHalfAt(this.lastS);
    return out;
  }

  terrainQuery(x: number, z: number, out: [number, number] = [0, 0]): [number, number] {
    this.query(x, z, out);
    if (!Number.isFinite(out[0]) || out[0] <= 12) return out;
    const p = this.pts;
    const blend = Math.min(80, Math.max(16, out[0] * 0.5));
    const reachSquared = (out[0] + blend) ** 2;
    let weight = 0, height = 0;
    for (const k of this.blendSamples) {
      const dx = p[k * 4] - x, dz = p[k * 4 + 2] - z;
      const distanceSquared = dx * dx + dz * dz;
      if (distanceSquared >= reachSquared) continue;
      const w = 1 - smoothstep(out[0] * out[0], reachSquared, distanceSquared);
      weight += w;
      height += w * p[k * 4 + 1];
    }
    if (weight > 0) out[1] = lerp(out[1], height / weight, smoothstep(12, 28, out[0]));
    return out;
  }

}
