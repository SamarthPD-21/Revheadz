export type TimingName = "audioGraph" | "ambienceGraph" | "shaders" | "world" | "render" | "sim" | "landmarks" | "journey" | "save";
/** Frames a capture holds: a 60-second run at 60 a second, with room to spare. */
export const CAPTURE_FRAMES = 4096;
export class FrameTimings {
  enabled = false;
  readonly samples: Record<TimingName, { count: number; totalMs: number; maxMs: number }> = {
    audioGraph: { count: 0, totalMs: 0, maxMs: 0 },
    ambienceGraph: { count: 0, totalMs: 0, maxMs: 0 },
    shaders: { count: 0, totalMs: 0, maxMs: 0 },
    world: { count: 0, totalMs: 0, maxMs: 0 },
    render: { count: 0, totalMs: 0, maxMs: 0 },
    sim: { count: 0, totalMs: 0, maxMs: 0 },
    landmarks: { count: 0, totalMs: 0, maxMs: 0 },
    journey: { count: 0, totalMs: 0, maxMs: 0 },
    save: { count: 0, totalMs: 0, maxMs: 0 },
  };
  start(): number { return this.enabled ? performance.now() : 0; }
  end(name: TimingName, start: number): void {
    if (!this.enabled) return;
    const ms = performance.now() - start;
    const sample = this.samples[name];
    sample.count++;
    sample.totalMs += ms;
    sample.maxMs = Math.max(sample.maxMs, ms);
  }
  /** Ring of the last rAF intervals (ms), allocated once; untouched unless enabled. */
  readonly intervals = new Float32Array(CAPTURE_FRAMES);
  intervalCount = 0;
  /** Ring of the resolution share of the last drawn frames; untouched unless enabled. */
  readonly scales = new Float32Array(CAPTURE_FRAMES);
  scaleCount = 0;
  drawnAt(scale: number): void {
    if (this.enabled) this.scales[this.scaleCount++ % this.scales.length] = scale;
  }
  /** Starts a fresh capture: forgets the intervals, scales and section totals. */
  reset(): void {
    this.intervalCount = this.scaleCount = 0;
    this.lastTick = 0;
    for (const k of Object.keys(this.samples) as TimingName[]) this.samples[k] = { count: 0, totalMs: 0, maxMs: 0 };
  }
  private lastTick = 0;
  tick(now: number): void {
    if (!this.enabled) return;
    if (this.lastTick) this.intervals[this.intervalCount++ % this.intervals.length] = now - this.lastTick;
    this.lastTick = now;
  }
  /** Frame interval at percentile p (0..1) over the retained window; allocates, call only when reporting. */
  percentile(p: number): number {
    const n = Math.min(this.intervalCount, this.intervals.length);
    if (!n) return 0;
    const sorted = this.intervals.slice(0, n).sort();
    return sorted[Math.min(n - 1, Math.floor(p * n))];
  }
}
