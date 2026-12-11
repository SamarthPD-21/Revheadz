export type TimingName = "audioGraph" | "ambienceGraph" | "shaders" | "world" | "render" | "landmarks" | "journey" | "save";
export class FrameTimings {
  enabled = false;
  readonly samples: Record<TimingName, { count: number; totalMs: number; maxMs: number }> = {
    audioGraph: { count: 0, totalMs: 0, maxMs: 0 },
    ambienceGraph: { count: 0, totalMs: 0, maxMs: 0 },
    shaders: { count: 0, totalMs: 0, maxMs: 0 },
    world: { count: 0, totalMs: 0, maxMs: 0 },
    render: { count: 0, totalMs: 0, maxMs: 0 },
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
}
