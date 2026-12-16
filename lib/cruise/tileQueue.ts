/**
 * Which tile builds go to the worker next, and which answers are still worth keeping. Plain data
 * only, so it is tested on the main thread: the nearest wanted tile goes first (re-ranked on every
 * pick, so a reversal or teleport needs no bookkeeping), the number in flight is capped, and an
 * answer that was dropped, evicted or built for old road is thrown away.
 */

import { tileJobCurrent, tileJobKey, type TileJob } from "./tileJob";
import type { TileRequest } from "./tileWorker";

/** A job's build identity apart from how much road it saw. */
const tileKey = (j: TileJob) => tileJobKey({ ...j, roadSamples: 0 });

export class TileQueue {
  private queued = new Map<string, TileJob>();
  private flying = new Map<number, TileJob>();
  private nextId = 1;

  constructor(private readonly maxInFlight = 2) {}

  get pending() { return this.queued.size + this.flying.size; }

  get inFlight() { return this.flying.size; }

  /**
   * Adds a job unless the same tile is already queued or in flight (built against less road is
   * fine: the caller drops jobs whose tile new road came near, so growth elsewhere costs no rebuild).
   */
  add(job: TileJob) {
    const key = tileKey(job);
    if (this.queued.has(key)) return;
    for (const f of this.flying.values()) if (tileKey(f) === key) return;
    this.queued.set(key, job);
  }

  /** Forgets queued jobs `keep` rejects; answers for ones already in flight are rejected on arrival. */
  retain(keep: (job: TileJob) => boolean) {
    for (const [key, job] of this.queued) if (!keep(job)) this.queued.delete(key);
  }

  /** The queued job with the lowest `cost` as a request, or null when full or empty. */
  next(cost: (job: TileJob) => number): TileRequest | null {
    if (this.flying.size >= this.maxInFlight) return null;
    let bestKey = "", best: TileJob | null = null, bestCost = Infinity;
    for (const [key, job] of this.queued) {
      const c = cost(job);
      if (best === null || c < bestCost) { best = job; bestKey = key; bestCost = c; }
    }
    if (!best) return null;
    this.queued.delete(bestKey);
    const id = this.nextId++;
    this.flying.set(id, best);
    return { id, job: best };
  }

  /** Frees the slot of answer `id` and says whether to keep it: still wanted, and the road it saw still stands. */
  accept(id: number, seed: number, roadSamples: number, wanted: (job: TileJob) => boolean = () => true): TileJob | null {
    const job = this.flying.get(id);
    if (!job) return null;
    this.flying.delete(id);
    return tileJobCurrent(job, seed, roadSamples) && wanted(job) ? job : null;
  }

  clear() { this.queued.clear(); this.flying.clear(); }
}
