import { clamp, fbm, gradientNoise, lerp, smoothstep, type Noise2 } from "./noise";
import { HIGHWAY_HALF, MAX_GRADE, Road, WATER_Y, STEP, mountainAt, type RoadPoint, roadHalfAt } from "./road";

export type RGB = [number, number, number];

/** Past this distance from the road the ground is left wild (mountains at full height), m. */
export const WILD_M = 420;
export const TERRAIN_VERSION = 5;
export const ROAD_MARGIN = 0.3;
export const SHOULDER_M = 1.8;

export const roadsideClearance = (halfWidth: number, radius: number) => halfWidth + SHOULDER_M + ROAD_MARGIN + radius;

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
    const r = 1 - Math.abs(fbm(this.nRidge, x / 1100, z / 1100, 4, 0.48));
    return r * r * 330 * mask;
  }

  dryness(x: number, z: number): number {
    return smoothstep(-0.35, 0.45, fbm(this.nDry, x / 3200, z / 3200, 2));
  }

  roadsideY(p: RoadPoint, d: number): number {
    const base = this.hills(p.x - Math.sin(p.heading) * d, p.z + Math.cos(p.heading) * d);
    return lerp(base, p.y - 1.8 + d * 0.65 * Math.tanh(p.curvature * 400), mountainAt(p.s ?? 0));
  }

  /** The ground at a point, given its distance from the road and the road's height there. */
  ground(x: number, z: number, roadDist: number, roadY: number, spacing = 4, roadS = 0, signedDist = 0): Ground {
    // the slopes start rising a stone's throw from the verge, so the road runs between them
    const wild = smoothstep(90, WILD_M, roadDist);
    const mountain = mountainAt(roadS) * (1 - smoothstep(220, 650, roadDist));
    const hillside = mountain > 0 ? 0.65 * Math.tanh(this.road.curvatureAt(roadS) * 400) : 0;
    const natural = this.hills(x, z) + this.ridge(x, z) * wild;
    const raw = lerp(natural, roadY - 1.8 + signedDist * hillside, mountain);
    // a flat verge just under the road (clear of its banking), then a bank up or down to the land
    const earthwork = lerp(Math.min(180, 55 + Math.abs(raw - roadY) * 5), 22, mountain);
    // Every corner of a triangle crossing the shoulder must stay below its lowest edge.
    const pad = Math.SQRT2 * spacing;
    const cut = HIGHWAY_HALF + SHOULDER_M + pad;
    const blend = smoothstep(cut, cut + earthwork, roadDist);
    const floor = roadY - ROAD_MARGIN - 0.95 - 0.05 * (HIGHWAY_HALF + SHOULDER_M) - MAX_GRADE * pad;
    const filled = lerp(floor, raw, blend);
    const underRoad = raw - signedDist * hillside * mountain * (1 - blend);
    const y = lerp(filled, Math.min(underRoad, filled), smoothstep(2, 4, roadY - underRoad));

    const dry = this.dryness(x, z);
    const tint = fbm(this.nTint, x / 90, z / 90, 2);
    let c: RGB = dry < 0.5 ? mix(LUSH, MEADOW, dry * 2) : mix(MEADOW, DRY, (dry - 0.5) * 2);
    // big, soft-edged patches of drier grass across the green country, like fields seen from a road
    const patch = smoothstep(0.18, 0.5, fbm(this.nTint, x / 420 + 31, z / 420 - 17, 2));
    c = mix(c, STRAW, patch * 0.38 * (1 - dry));
    c = scale(c, 1 + tint * 0.14);
    // steepness, from the land's slope at this point
    const e = 2;
    const sx = (this.heightRaw(x + e, z, wild) - this.heightRaw(x - e, z, wild)) / (2 * e);
    const sz = (this.heightRaw(x, z + e, wild) - this.heightRaw(x, z - e, wild)) / (2 * e);
    const slope = Math.max(Math.hypot(sx, sz), Math.abs(hillside) * mountain) * blend;
    c = mix(c, ROCK, smoothstep(0.45, 0.95, slope));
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

  private heightRaw(x: number, z: number, wild: number) {
    return this.hills(x, z) + this.ridge(x, z) * wild;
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
    this.coarse = [];
    for (let k = 0; k < this.count; k += 8) this.coarse.push(k);
    if (this.count && this.coarse[this.coarse.length - 1] !== this.count - 1) this.coarse.push(this.count - 1);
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
    const reach = Math.sqrt(best) + 8 * STEP;
    let bestT = 0;
    // Refine every nearby block, including separate passes through the same tile.
    for (let c = 0; c < this.coarse.length; c++) {
      const start = this.coarse[c];
      if (Math.hypot(p[start * 4] - x, p[start * 4 + 2] - z) > reach) continue;
      for (let k = Math.max(0, start - 8); k < Math.min(this.count - 1, start + 8); k++) {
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
}
