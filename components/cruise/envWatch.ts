export type EnvMiss = { key: number; ms: number };

/** ?debug only: counts reflection-cache hits and the cost of each miss (a synchronous PMREM filter). */
export class EnvWatch {
  hits = 0;
  /** Misses in order; `ms` is the CPU time the filter call blocked for. */
  readonly misses: EnvMiss[] = [];
  /** Keys in the order the light reached them, for checking a forecast against what happened. */
  readonly keys: number[] = [];

  hit(key: number): void {
    this.hits++;
    this.keys.push(key);
  }

  miss(key: number, ms: number): void {
    this.misses.push({ key, ms });
    this.keys.push(key);
  }

  report() {
    const n = this.misses.length;
    let total = 0;
    let worst = 0;
    for (const m of this.misses) {
      total += m.ms;
      if (m.ms > worst) worst = m.ms;
    }
    return { hits: this.hits, misses: n, hitRate: this.hits + n ? this.hits / (this.hits + n) : null, meanMissMs: n ? total / n : null, worstMissMs: worst, keys: this.keys.slice() };
  }
}
