import { mulberry32, smoothstep } from "./noise";

/** Half the road's width: two 3.6 m lanes and a strip of shoulder each side, m. */
export const ROAD_HALF = 4.2;
export const HIGHWAY_HALF = 7.8;
/** Shape version for saved road positions and terrain tiles. */
export const ROAD_VERSION = 7;

/** Broad valley shoulders taper over 600 m at either end of the sweepers. */
export function highwayAt(s: number): number {
  const u = Math.max(0, s) % 18000;
  return smoothstep(11000, 11600, u) * (1 - smoothstep(13400, 14000, u));
}

export const roadHalfAt = (s: number): number => ROAD_HALF + (HIGHWAY_HALF - ROAD_HALF) * highwayAt(s);
/** Where the middle of the right-hand lane is, from the centre line, m. */
export const LANE_OFFSET = 1.9;
/** Spacing of the road's samples along its length, m. */
export const STEP = 2;
/** The sea (and every lake) sits at this height; the road never dips below it. */
export const WATER_Y = 0;
/** The steepest the road ever climbs or falls, as a fraction (10%). */
export const MAX_GRADE = 0.10;
/** At 400 km/h this asks for less than 0.28 g, including the district transitions. */
const MAX_VERTICAL_CURVATURE = 0.00022;
/** The road's height is the ground's averaged over this many samples either side. */
const Y_WINDOW = 70;
/** The tightest bend, m of radius. */
export const MIN_RADIUS = 70;
/** Road is laid this far past what has been asked for, so its height window is always full. */
const LEAD = (Y_WINDOW + 2) * STEP;

export interface RoadPoint {
  x: number;
  y: number;
  z: number;
  /** Direction of travel in the ground plane, radians: (cos, sin) in (x, z). */
  heading: number;
  /** 1/radius, + bends right. */
  curvature: number;
  /** Rise per metre. */
  grade: number;
  halfWidth?: number;
  s?: number;
  /** Rise across the road, eased over a long transition. */
  bank?: number;
}

/**
 * The road across its width: offset from the centre line (m), drop below the surface (m) and
 * texture u. Flat across the lanes, then a gravel shoulder falling away to the verge.
 */
export const ROAD_SECTION: [number, number, number][] = [
  [-(ROAD_HALF + 1.8), -0.18, 0],
  [-(ROAD_HALF + 0.6), -0.07, 0.07],
  [-ROAD_HALF, 0, 0.1],
  [-ROAD_HALF / 2, 0, 0.3],
  [0, 0, 0.5],
  [ROAD_HALF / 2, 0, 0.7],
  [ROAD_HALF, 0, 0.9],
  [ROAD_HALF + 0.6, -0.07, 0.93],
  [ROAD_HALF + 1.8, -0.18, 1],
];

/** How far the road's edge has dropped `d` metres from the centre line (0 on the lanes). */
export function sectionDrop(d: number, halfWidth = ROAD_HALF): number {
  const a = Math.abs(d) - halfWidth + ROAD_HALF;
  if (a <= ROAD_HALF) return 0;
  if (a <= ROAD_HALF + 0.6) return (-0.07 * (a - ROAD_HALF)) / 0.6;
  return -0.07 - (0.11 * Math.min(1, (a - ROAD_HALF - 0.6) / 1.2));
}

/** How much the road leans into a bend: how far it drops per metre towards the inside of it. */
export const bankOf = (curvature: number): number => 0.05 * Math.tanh(curvature * 600);

/** Height of the road's surface `d` metres right of the centre line, banked into bends. */
export const surfaceY = (p: RoadPoint, d: number): number => p.y - (p.bank ?? bankOf(p.curvature)) * d;

/** The right-hand side of the road at this heading (y up, so right is (-sin, cos)). */
export const rightOf = (heading: number): [number, number] => [-Math.sin(heading), Math.cos(heading)];

export type Stretch = "country" | "mountain" | "valley";

export function stretchAt(s: number): Stretch {
  const u = Math.max(0, s) % 18000;
  return u >= 4000 && u < 11000 ? "mountain" : u >= 11000 && u < 14000 ? "valley" : "country";
}

/** A complete climb, rounded summit and descent in each mountain district. */
export function mountainHeightAt(s: number): number {
  const u = Math.max(0, s) % 18000;
  if (u <= 4000 || u >= 11000) return 0;
  return 280 * Math.sin(Math.PI * (u - 4000) / 7000) ** 2;
}

/** Fade the supporting hillside into the surrounding country at the mountain's feet. */
export function mountainAt(s: number): number {
  const u = Math.max(0, s) % 18000;
  return smoothstep(4000, 4600, u) * (1 - smoothstep(10400, 11000, u));
}

/** Seeded pieces with eased curvature and a forward corridor between switchbacks. */
class Plan {
  /** Per piece: where it starts (m), its length, its full curvature (0 on a straight), its transition. */
  private readonly start: number[] = [];
  private readonly len: number[] = [];
  private readonly k: number[] = [];
  private readonly ease: number[] = [];
  private end = 0;
  private heading = 0;
  private aim = 0;
  private lastSign = 1;
  private hint = 0;

  constructor(private readonly rand: () => number) {
    // somewhere straight to start on
    this.push(160, 0, 0);
  }

  private push(length: number, k: number, ease: number) {
    this.start.push(this.end);
    this.len.push(length);
    this.k.push(k);
    this.ease.push(ease);
    this.end += length;
    // a corner turns the road by k over its flat middle plus half of each transition
    this.heading += k * (length - ease);
  }

  private next() {
    const r = this.rand;
    const u = this.end % 18000;
    const mountain = stretchAt(this.end) === "mountain";
    const valley = stretchAt(this.end) === "valley";
    const remaining = (u < 4000 ? 4000 : mountain ? 11000 : valley ? 14000 : 18000) - u;
    if (remaining < 140) {
      this.push(remaining, 0, 0);
      return;
    }
    this.aim = Math.max(-0.08, Math.min(0.08, this.aim + (r() - 0.5) * 0.04));
    const radius = mountain ? 78 + r() * 42 : valley ? 380 + r() * 420 : 180 + r() * 260;
    const dev = this.heading - this.aim;
    const sign = mountain || Math.abs(dev) > 0.6 ? (dev > 0 ? -1 : 1) : r() < 0.8 ? -this.lastSign : this.lastSign;
    const angle = mountain ? Math.min(2.8, 1.42 - sign * dev) : Math.min(0.55 + r() * 0.75, 1.42 - sign * dev);
    const transition = mountain ? 65 : 80 + radius * 0.12;
    const length = Math.min(remaining, Math.max(180, Math.max(0.1, angle) * radius + transition));
    const ease = Math.min(length / 2, transition);
    this.push(length, sign * Math.min(1 / radius, Math.max(0.1, angle) / (length - ease)), ease);
    this.lastSign = sign;
    if (!mountain && remaining - length > 160 && r() < 0.16) {
      this.push(Math.min(remaining - length, 120 + r() * 360), 0, 0);
    }
  }

  /** The planned curvature at arc length s. */
  at(s: number): number {
    if (s < 0) s = 0;
    while (this.end <= s) this.next();
    // the piece holding s: usually the one asked about last, or the next
    let i = this.hint;
    if (this.start[i] > s || this.start[i] + this.len[i] <= s) {
      let lo = 0;
      let hi = this.start.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (this.start[mid] <= s) lo = mid;
        else hi = mid - 1;
      }
      i = lo;
      this.hint = i;
    }
    const k = this.k[i];
    if (k === 0) return 0;
    const u = s - this.start[i];
    const e = this.ease[i];
    const L = this.len[i];
    const w = u < e ? smoothstep(0, e, u) : u > L - e ? smoothstep(0, e, L - u) : 1;
    return k * w;
  }
}

class Growable {
  data = new Float64Array(4096);
  length = 0;
  push(v: number) {
    if (this.length === this.data.length) {
      const next = new Float64Array(this.data.length * 2);
      next.set(this.data);
      this.data = next;
    }
    this.data[this.length++] = v;
  }
}

/**
 * A road that never ends, laid out as you go: a seeded wander of bends and straights over
 * the hills. Sample i sits at arc length i * STEP. Deterministic for a seed, whatever order
 * it is asked about in.
 */
export class Road {
  private readonly xs = new Growable();
  private readonly zs = new Growable();
  private readonly hs = new Growable();
  private readonly ground = new Growable();
  private readonly ys = new Growable();
  private readonly grades = new Growable();
  private readonly banks = new Growable();
  private readonly bankRates = new Growable();
  /** Spatial hash of sample indices, 32 m cells, for "how far is the road from here". */
  private readonly cells = new Map<number, number[]>();
  private readonly plan: Plan;
  private readonly wobble: { amp: number; k: number; phase: number }[];

  constructor(
    seed: number,
    /** The rolling ground underneath the planned mountain profile. */
    private readonly groundAt: (x: number, z: number) => number,
  ) {
    const rand = mulberry32(seed ^ 0x5eed);
    const wave = (len: number, amp: number) => ({ amp, k: (2 * Math.PI) / len, phase: rand() * Math.PI * 2 });
    // a faint drift on top of everything, so even a straight isn't ruled
    this.wobble = [wave(900, 1 / 4000), wave(370, 1 / 6000)];
    this.plan = new Plan(mulberry32(seed ^ 0xc0e2));
    this.xs.push(0);
    this.zs.push(0);
    this.hs.push(0);
    this.ground.push(groundAt(0, 0));
    this.index(0);
  }

  /** Curvature at arc length s: one corner after another, now and then a short straight between. */
  curvatureAt(s: number): number {
    let k = this.plan.at(s);
    for (const w of this.wobble) k += w.amp * Math.sin(w.k * s + w.phase) * (1 - highwayAt(s) * 0.95);
    return Math.max(-1 / MIN_RADIUS, Math.min(1 / MIN_RADIUS, k));
  }

  /** How far along the road has been laid (with heights), m. */
  get length(): number {
    return (this.ys.length - 1) * STEP;
  }

  /** Lays road (with heights) out to at least arc length s. */
  ensure(s: number): void {
    const need = Math.ceil(s / STEP) + 1;
    while (this.xs.length < need + Y_WINDOW + 2) this.extendPlan();
    while (this.ys.length < need) this.extendHeight();
  }

  private extendPlan() {
    const i = this.xs.length;
    const s0 = (i - 1) * STEP;
    const h0 = this.hs.data[i - 1];
    // integrate the heading over the step (midpoint rule), then move along the mean heading
    const h1 = h0 + this.curvatureAt(s0 + STEP / 2) * STEP;
    const hm = (h0 + h1) / 2;
    const x = this.xs.data[i - 1] + Math.cos(hm) * STEP;
    const z = this.zs.data[i - 1] + Math.sin(hm) * STEP;
    this.xs.push(x);
    this.zs.push(z);
    this.hs.push(h1);
    this.ground.push(this.groundAt(x, z));
    this.index(i);
  }

  private extendHeight() {
    const i = this.ys.length;
    // the land averaged along the road, so it rides the hills without every bump
    let sum = 0;
    let n = 0;
    for (let j = Math.max(0, i - Y_WINDOW); j <= i + Y_WINDOW; j++) {
      sum += this.ground.data[j];
      n++;
    }
    const target = Math.max(WATER_Y + 1.6, sum / n) + mountainHeightAt(i * STEP);
    const bankTarget = bankOf(this.curvatureAt(i * STEP + 80));
    if (i === 0) {
      this.banks.push(bankTarget);
      this.bankRates.push(0);
    } else {
      const bank = this.banks.data[i - 1];
      const rate = this.bankRates.data[i - 1];
      const acceleration = Math.max(-0.000001, Math.min(0.000001, (bankTarget - bank) / (180 * 180) - 2 * rate / 180));
      this.bankRates.push(rate + acceleration * STEP);
      this.banks.push(bank + rate * STEP + acceleration * STEP * STEP / 2);
    }
    if (i === 0) {
      this.ys.push(target);
      this.grades.push(0);
      return;
    }
    const prev = this.ys.data[i - 1];
    const grade = this.grades.data[i - 1];
    const limit = MAX_GRADE;
    const acceleration = Math.max(-MAX_VERTICAL_CURVATURE, Math.min(MAX_VERTICAL_CURVATURE,
      (target - prev) / (220 * 220) - 2 * grade / 220));
    let next = Math.max(-limit, Math.min(limit, grade + acceleration * STEP));
    // Leave enough room to flatten above the water even on a long descending approach.
    const floor = -Math.sqrt(2 * MAX_VERTICAL_CURVATURE * Math.max(0, prev - WATER_Y - 1.6));
    next = Math.max(next, Math.min(0, grade + MAX_VERTICAL_CURVATURE * STEP, floor));
    this.grades.push(next);
    this.ys.push(prev + (grade + next) * STEP / 2);
  }

  private cellKey(x: number, z: number) {
    return (Math.floor(x / 32) + 32768) * 65536 + (Math.floor(z / 32) + 32768);
  }

  private index(i: number) {
    const key = this.cellKey(this.xs.data[i], this.zs.data[i]);
    let list = this.cells.get(key);
    if (!list) this.cells.set(key, (list = []));
    list.push(i);
  }

  /** The road at arc length s (laid out first if need be), interpolated between samples. */
  at(s: number, out: RoadPoint = { x: 0, y: 0, z: 0, heading: 0, curvature: 0, grade: 0 }): RoadPoint {
    if (s < 0) s = 0;
    this.ensure(s + LEAD);
    const f = s / STEP;
    const i = Math.min(Math.floor(f), this.ys.length - 2);
    const t = f - i;
    const h0 = this.hs.data[i];
    const h1 = this.hs.data[i + 1];
    const w = t * t * (3 - 2 * t);
    const a = t * (1 - t) * (1 - t) * STEP;
    const b = t * t * (t - 1) * STEP;
    out.s = s;
    out.x = this.xs.data[i] * (1 - w) + this.xs.data[i + 1] * w + Math.cos(h0) * a + Math.cos(h1) * b;
    out.z = this.zs.data[i] * (1 - w) + this.zs.data[i + 1] * w + Math.sin(h0) * a + Math.sin(h1) * b;
    const g0 = this.grades.data[i];
    const dg = this.grades.data[i + 1] - g0;
    out.y = this.ys.data[i] + STEP * (g0 * t + dg * t * t / 2);
    const rate = this.bankRates.data[i];
    const dr = this.bankRates.data[i + 1] - rate;
    out.bank = this.banks.data[i] + STEP * (rate * t + dr * t * t / 2);
    out.heading = h0 + (h1 - h0) * t;
    out.curvature = this.curvatureAt(s);
    out.halfWidth = roadHalfAt(s);
    out.grade = g0 + dg * t;
    return out;
  }

  mountainSupport(x: number, z: number, from = 0): number {
    let height = 0;
    for (let i = Math.ceil(from / 32) * 32; i < this.ys.length; i += 32) {
      const dx = this.xs.data[i] - x, dz = this.zs.data[i] - z;
      const squared = dx * dx + dz * dz;
      if (squared >= 1100 * 1100) continue;
      const distance = Math.sqrt(squared);
      height = Math.max(height, mountainHeightAt(i * STEP) * (1 - smoothstep(100, 1100, distance)));
    }
    return height;
  }

  /** Raw sample i: position and height (assumes it has been laid). */
  sample(i: number, out: [number, number, number] = [0, 0, 0]): [number, number, number] {
    out[0] = this.xs.data[i];
    out[1] = this.ys.data[i];
    out[2] = this.zs.data[i];
    return out;
  }

  get samples(): number {
    return this.ys.length;
  }

  /**
   * Sample indices (with heights) whose points lie within the box, every `every`-th one.
   * For working out distances to the road over a patch of ground.
   */
  samplesNear(x0: number, z0: number, x1: number, z1: number, every = 1): number[] {
    const out: number[] = [];
    const limit = this.ys.length;
    const cx0 = Math.floor(x0 / 32), cx1 = Math.floor(x1 / 32);
    const cz0 = Math.floor(z0 / 32), cz1 = Math.floor(z1 / 32);
    if ((cx1 - cx0 + 1) * (cz1 - cz0 + 1) > this.cells.size) {
      for (const [key, list] of this.cells) {
        const cx = Math.floor(key / 65536) - 32768;
        const cz = key % 65536 - 32768;
        if (cx < cx0 || cx > cx1 || cz < cz0 || cz > cz1) continue;
        for (const i of list) if (i < limit && i % every === 0) out.push(i);
      }
    } else {
      for (let cx = cx0; cx <= cx1; cx++) {
        for (let cz = cz0; cz <= cz1; cz++) {
          const list = this.cells.get((cx + 32768) * 65536 + (cz + 32768));
          if (!list) continue;
          for (const i of list) if (i < limit && i % every === 0) out.push(i);
        }
      }
    }
    return out.sort((a, b) => a - b);
  }
}
