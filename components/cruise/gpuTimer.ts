const SLOTS = 8;

/** Asynchronous whole-frame GPU timing (EXT_disjoint_timer_query_webgl2). Results are read frames later; nothing here stalls the pipeline. */
export class GpuTimer {
  /** Last 512 GPU frame times (ms), allocated once. */
  readonly ms = new Float32Array(512);
  count = 0;
  disjoint = 0;
  /** Most recent GPU frame time (ms); NaN until the first result arrives. */
  latest = NaN;
  private readonly ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number };
  private readonly queries: (WebGLQuery | null)[];
  private head = 0;
  private tail = 0;
  private open = false;
  /** Queries issued before these positions are unusable: the GPU was disjoint, or a new capture began. */
  private disjointBefore = 0;
  private captureFrom = 0;

  constructor(private readonly gl: WebGL2RenderingContext) {
    const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
    if (!ext) throw new Error("no timer query");
    this.ext = ext;
    this.queries = Array.from({ length: SLOTS }, () => gl.createQuery());
  }

  static create(gl: WebGL2RenderingContext): GpuTimer | null {
    try { return new GpuTimer(gl); } catch { return null; }
  }

  /** Only one elapsed-time query may run at once: a second begin before end is ignored. */
  begin(): void {
    this.collect();
    if (this.open || this.head - this.tail >= SLOTS) return;
    const q = this.queries[this.head % SLOTS];
    if (!q) return;
    this.gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this.open = true;
  }

  end(): void {
    if (!this.open) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.head++;
    this.open = false;
  }

  private collect(): void {
    const gl = this.gl;
    while (this.tail < this.head) {
      const q = this.queries[this.tail % SLOTS]!;
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) return;
      // reading the flag clears it, so it has to cover everything still in flight
      if (gl.getParameter(this.ext.GPU_DISJOINT_EXT)) this.disjointBefore = this.head;
      if (this.tail < this.disjointBefore) this.disjoint++;
      else {
        this.latest = Number(gl.getQueryParameter(q, gl.QUERY_RESULT)) / 1e6;
        if (this.tail >= this.captureFrom) this.ms[this.count++ % this.ms.length] = this.latest;
      }
      this.tail++;
    }
  }

  /** Starts a fresh capture; `latest` stays, as the resolution governor reads it. */
  reset(): void {
    this.count = this.disjoint = 0;
    this.captureFrom = this.head + Number(this.open);
  }

  /** Mean GPU frame time over the retained window, or null with no measurement (call when reporting). */
  mean(): number | null {
    const n = Math.min(this.count, this.ms.length);
    let sum = 0;
    for (let i = 0; i < n; i++) sum += this.ms[i];
    return n ? sum / n : null;
  }

  /** GPU frame time at percentile p (0..1), or null with no measurement; allocates, call only when reporting. */
  percentile(p: number): number | null {
    const n = Math.min(this.count, this.ms.length);
    if (!n) return null;
    return this.ms.slice(0, n).sort()[Math.min(n - 1, Math.floor(p * n))];
  }

  dispose(): void {
    for (const q of this.queries) this.gl.deleteQuery(q);
  }
}
