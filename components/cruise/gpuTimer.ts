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
  private readonly queries: (WebGLQuery | null)[] = new Array(SLOTS).fill(null);
  private head = 0;
  private tail = 0;
  private open = false;

  constructor(private readonly gl: WebGL2RenderingContext) {
    const ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
    if (!ext) throw new Error("no timer query");
    this.ext = ext;
  }

  static create(gl: WebGL2RenderingContext): GpuTimer | null {
    try { return new GpuTimer(gl); } catch { return null; }
  }

  begin(): void {
    this.collect();
    if (this.open || this.head - this.tail >= SLOTS) return;
    const q = this.gl.createQuery();
    if (!q) return;
    this.queries[this.head % SLOTS] = q;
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
      if (gl.getParameter(this.ext.GPU_DISJOINT_EXT)) this.disjoint++;
      else this.ms[this.count++ % this.ms.length] = this.latest = Number(gl.getQueryParameter(q, gl.QUERY_RESULT)) / 1e6;
      gl.deleteQuery(q);
      this.queries[this.tail % SLOTS] = null;
      this.tail++;
    }
  }

  /** Mean GPU frame time over the retained window (call when reporting). */
  mean(): number {
    const n = Math.min(this.count, this.ms.length);
    let sum = 0;
    for (let i = 0; i < n; i++) sum += this.ms[i];
    return n ? sum / n : 0;
  }
}
