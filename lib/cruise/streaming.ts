import { BufferGeometry, Float32BufferAttribute, type BufferAttribute } from "three";

const clock = () => performance.now();

/** Runs small, resumable pieces without starting another after the deadline. */
export function runSlice(work: Iterator<unknown>, budgetMs: number, now = clock): boolean {
  const end = now() + Math.max(0, budgetMs);
  while (now() < end) {
    if (work.next().done) return true;
  }
  return false;
}

/** Keeps released buffers for the next build, up to `capacity`; the rest are dropped. */
export class BufferPool<T> {
  private readonly free: T[] = [];
  private readonly lent = new Set<T>();
  private bounded = false;
  private closed = false;
  created = 0;
  peak = 0;
  constructor(private readonly create: () => T, private readonly drop: (item: T) => void, private readonly capacity: number) {}
  get size(): number { return this.free.length; }
  get active(): number { return this.lent.size; }

  /** Reserve this size class at load or quality change. Driving cannot grow it. */
  prewarm(count = this.capacity): void {
    if (this.closed || !Number.isInteger(count) || count < 0 || count > this.capacity) throw new RangeError("Invalid pool reservation");
    this.bounded = true;
    while (this.size + this.active < count) {
      this.free.push(this.create());
      this.created++;
    }
  }

  acquire(): T {
    if (this.closed || (this.bounded && !this.size)) throw new Error("Pool unavailable");
    if (!this.size) this.created++;
    const item = this.size ? this.free.pop()! : this.create();
    this.lent.add(item);
    this.peak = Math.max(this.peak, this.active);
    return item;
  }
  release(item: T): void {
    if (!this.lent.delete(item)) throw new Error("Invalid pool release");
    if (!this.closed && this.free.length < this.capacity) this.free.push(item);
    else this.drop(item);
  }
  dispose(): void {
    this.closed = true;
    for (const item of this.free) this.drop(item);
    this.free.length = 0;
  }
}

export const SCENERY_CELL = 20;
export const SCENERY_LOOKAHEAD = 24;

/** Conservative bands include the cell's corners and the next buffer refresh. */
export function sceneryBand(distance: number, start: number, end: number): { near: boolean; far: boolean } {
  const margin = SCENERY_CELL / Math.SQRT2 + SCENERY_LOOKAHEAD;
  return { near: distance <= end + margin, far: distance >= start - margin };
}

/** The same welding as three's mergeVertices on an unindexed geometry, paused every `every` vertices. */
export function* mergeVerticesSteps(geometry: BufferGeometry, every = 256, tolerance = 1e-4): Generator<void, BufferGeometry> {
  const names = Object.keys(geometry.attributes);
  const sources = names.map((name) => geometry.getAttribute(name) as BufferAttribute);
  const merged = sources.map((attr) => new Float32Array(attr.count * attr.itemSize));
  const count = geometry.getAttribute("position").count;
  const multiplier = Math.pow(10, Math.log10(1 / tolerance));
  const additive = tolerance * 0.5 * multiplier;
  const seen = new Map<string, number>();
  const index: number[] = [];
  let next = 0;
  for (let i = 0; i < count; i++) {
    let hash = "";
    for (const attr of sources) {
      for (let k = 0; k < attr.itemSize; k++) hash += `${~~(attr.getComponent(i, k) * multiplier + additive)},`;
    }
    let at = seen.get(hash);
    if (at === undefined) {
      at = next++;
      seen.set(hash, at);
      sources.forEach((attr, a) => { for (let k = 0; k < attr.itemSize; k++) merged[a][at! * attr.itemSize + k] = attr.getComponent(i, k); });
    }
    index.push(at);
    if (i % every === every - 1) yield;
  }
  const result = new BufferGeometry();
  names.forEach((name, a) => result.setAttribute(name, new Float32BufferAttribute(merged[a].slice(0, next * sources[a].itemSize), sources[a].itemSize)));
  result.setIndex(index);
  return result;
}
