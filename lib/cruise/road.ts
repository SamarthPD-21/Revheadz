import { mulberry32, smoothstep } from "./noise";

/** Half the road's width: two 3.6 m lanes and a strip of shoulder each side, m. */
export const ROAD_HALF = 4.2;
export const HIGHWAY_HALF = 7.8;
/** Shape version for saved road positions and terrain tiles. */
export const ROAD_VERSION = 6;

/** Broad highway shoulders taper over 600 m at either end of each 18 km district. */
export function highwayAt(s: number): number {
  const u = Math.max(0, s) % 18000;
  return smoothstep(7000, 7600, u) * (1 - smoothstep(17400, 18000, u));
}

export const roadHalfAt = (s: number): number => ROAD_HALF + (HIGHWAY_HALF - ROAD_HALF) * highwayAt(s);
/** Where the middle of the right-hand lane is, from the centre line, m. */
export const LANE_OFFSET = 1.9;
/** Spacing of the road's samples along its length, m. */
export const STEP = 2;
/** The sea (and every lake) sits at this height; the road never dips below it. */
export const WATER_Y = 0;
/** The steepest the road ever climbs or falls, as a fraction (8%). */
const MAX_GRADE = 0.08;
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
  /** Rise across the road, eased over a long transition. */
  bank?: number;
}

/**
 * The road across its width: offset from the centre line (m), drop below the surface (m) and
 * texture u. Flat across the lanes, then a gravel shoulder falling away to the verge.
 */
export const ROAD_SECTION: [number, number, number][] = [
  [-(ROAD_HALF + 1.8), -0.95, 0],
  [-(ROAD_HALF + 0.6), -0.07, 0.07],
  [-ROAD_HALF, 0, 0.1],
  [-ROAD_HALF / 2, 0, 0.3],
  [0, 0, 0.5],
  [ROAD_HALF / 2, 0, 0.7],
  [ROAD_HALF, 0, 0.9],
  [ROAD_HALF + 0.6, -0.07, 0.93],
  [ROAD_HALF + 1.8, -0.95, 1],
];

/** How far the road's edge has dropped `d` metres from the centre line (0 on the lanes). */
export function sectionDrop(d: number, halfWidth = ROAD_HALF): number {
  const a = Math.abs(d) - halfWidth + ROAD_HALF;
  if (a <= ROAD_HALF) return 0;
  if (a <= ROAD_HALF + 0.6) return (-0.07 * (a - ROAD_HALF)) / 0.6;
  return -0.07 - (0.88 * Math.min(1, (a - ROAD_HALF - 0.6) / 1.2));
}

/** How much the road leans into a bend: how far it drops per metre towards the inside of it. */
export const bankOf = (curvature: number): number => 0.05 * Math.tanh(curvature * 600);

/** Height of the road's surface `d` metres right of the centre line, banked into bends. */
export const surfaceY = (p: RoadPoint, d: number): number => p.y - (p.bank ?? bankOf(p.curvature)) * d;

/** The right-hand side of the road at this heading (y up, so right is (-sin, cos)). */
export const rightOf = (heading: number): [number, number] => [-Math.sin(heading), Math.cos(heading)];

/**
 * Districts alternate hill bends, open sweepers and a long highway. Corners ease in and
 * out, with the heading kept near a slowly wandering aim so the route never folds back.
 * Pieces are planned in seed order, independent of how far ahead the road is queried.
 */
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
    const highway = u >= 7000;
    const sweeper = u >= 4000 && !highway;
    const remaining = (highway ? 18000 : sweeper ? 7000 : 4000) - u;
    if (remaining < 180) {
      this.push(remaining, 0, 0);
      return;
    }
    this.aim += (r() - 0.5) * 0.18;
    // Enough uninterrupted room for the fast cars to stretch their legs.
    if (highway && r() < 0.65) {
      this.push(Math.min(remaining, 2800 + r() * 2200), 0, 0);
      return;
    }
    const pick = r();
    const radius = highway ? 3500 + r() * 5000 : sweeper ? 450 + r() * 650 : pick < 0.25 ? MIN_RADIUS + r() * 60 : 150 + r() * 220;
    let angle = highway ? 0.12 + r() * 0.22 : sweeper ? 0.35 + r() * 0.55 : 0.6 + r() * 1.3;
    const dev = this.heading - this.aim;
    let sign = Math.abs(dev) > 0.6 ? -Math.sign(dev) : r() < 0.7 ? -this.lastSign : this.lastSign;
    if (1.4 - sign * dev < 0.3) sign = -sign;
    angle = Math.min(angle, Math.max(0.05, 1.4 - sign * dev));
    const length = Math.min(remaining, Math.max(220, angle * radius + 90 + radius * 0.18));
    const ease = Math.min(length / 2, 90 + radius * 0.18);
    this.push(length, sign * Math.min(1 / radius, angle / (length - ease)), ease);
    this.lastSign = sign;
    if (!highway && remaining - length > 100 && r() < 0.35) {
      this.push(Math.min(remaining - length, 50 + r() * (sweeper ? 300 : 100)), 0, 0);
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
    /** The lie of the land the road follows (no mountains: those keep away from it). */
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
    const target = Math.max(WATER_Y + 1.6, sum / n);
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
    const s = i * STEP;
    // Start easing the grade before the fast district, and keep it gentle until its end.
    const highway = Math.max(highwayAt(s - 600), highwayAt(s), highwayAt(s + 600));
    const limit = MAX_GRADE + (0.025 - MAX_GRADE) * highway;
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
    const L = (a: Float64Array) => a[i] + (a[i + 1] - a[i]) * t;
    const h0 = this.hs.data[i];
    const h1 = this.hs.data[i + 1];
    const w = t * t * (3 - 2 * t);
    const a = t * (1 - t) * (1 - t) * STEP;
    const b = t * t * (t - 1) * STEP;
    out.x = this.xs.data[i] * (1 - w) + this.xs.data[i + 1] * w + Math.cos(h0) * a + Math.cos(h1) * b;
    out.z = this.zs.data[i] * (1 - w) + this.zs.data[i + 1] * w + Math.sin(h0) * a + Math.sin(h1) * b;
    const g0 = this.grades.data[i];
    const dg = this.grades.data[i + 1] - g0;
    out.y = this.ys.data[i] + STEP * (g0 * t + dg * t * t / 2);
    const rate = this.bankRates.data[i];
    const dr = this.bankRates.data[i + 1] - rate;
    out.bank = this.banks.data[i] + STEP * (rate * t + dr * t * t / 2);
    out.heading = L(this.hs.data);
    out.curvature = this.curvatureAt(s);
    out.halfWidth = roadHalfAt(s);
    out.grade = g0 + dg * t;
    return out;
  }

  /** Raw sample i: position and height (assumes it has been laid). */
  sample(i: number): [number, number, number] {
    return [this.xs.data[i], this.ys.data[i], this.zs.data[i]];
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
    for (let cx = Math.floor(x0 / 32); cx <= Math.floor(x1 / 32); cx++) {
      for (let cz = Math.floor(z0 / 32); cz <= Math.floor(z1 / 32); cz++) {
        const list = this.cells.get((cx + 32768) * 65536 + (cz + 32768));
        if (!list) continue;
        for (const i of list) if (i < limit && i % every === 0) out.push(i);
      }
    }
    return out.sort((a, b) => a - b);
  }
}
