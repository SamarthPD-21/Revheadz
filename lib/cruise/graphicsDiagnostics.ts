/**
 * Fixed-size counters for graphics diagnostics. Everything is allocated once; recording a frame or a
 * pass writes into these arrays and allocates nothing. Timing is only recorded while `enabled` is set,
 * which follows the existing debug/profiling path.
 */
export const DIAGNOSTIC_NAMES = [
  "residentGeometry",
  "submittedGeometry",
  "residentInstances",
  "submittedInstances",
  "residentTriangles",
  "submittedTriangles",
  "residentPlants",
  "submittedPlants",
  "rejectedBatches",
  "shadowCasters",
  "uploadedBytes",
  "poolMisses",
  "streamingMs",
  "cullMs",
] as const;

export type DiagnosticName = (typeof DIAGNOSTIC_NAMES)[number];

export const PASS_NAMES = ["captures", "composer", "scene", "reflection", "clouds", "bloom", "output", "scattering"] as const;

export type PassName = (typeof PASS_NAMES)[number];

export interface PassCost {
  samples: number;
  meanMs: number;
  lastMs: number;
}

export type DiagnosticsSnapshot = Record<DiagnosticName, number> & {
  passes: Record<PassName, PassCost>;
};

const INDEX = Object.fromEntries(DIAGNOSTIC_NAMES.map((name, i) => [name, i])) as Record<DiagnosticName, number>;
const PASS_INDEX = Object.fromEntries(PASS_NAMES.map((name, i) => [name, i])) as Record<PassName, number>;

export class GraphicsDiagnostics {
  enabled = false;
  readonly counters = new Float64Array(DIAGNOSTIC_NAMES.length);
  readonly passLast = new Float32Array(PASS_NAMES.length);
  readonly passSum = new Float64Array(PASS_NAMES.length);
  readonly passSamples = new Uint32Array(PASS_NAMES.length);

  get(name: DiagnosticName): number {
    return this.counters[INDEX[name]];
  }

  set(name: DiagnosticName, value: number): void {
    if (this.enabled) this.counters[INDEX[name]] = value;
  }

  add(name: DiagnosticName, delta: number): void {
    if (this.enabled) this.counters[INDEX[name]] += delta;
  }

  max(name: DiagnosticName, value: number): void {
    if (!this.enabled) return;
    const i = INDEX[name];
    if (value > this.counters[i]) this.counters[i] = value;
  }

  /** Records one optional pass cost, ms. No-op while diagnostics are off. */
  pass(name: PassName, ms: number): void {
    if (!this.enabled || !Number.isFinite(ms)) return;
    const i = PASS_INDEX[name];
    this.passLast[i] = ms;
    this.passSum[i] += ms;
    this.passSamples[i]++;
  }

  reset(): void {
    this.counters.fill(0);
    this.passLast.fill(0);
    this.passSum.fill(0);
    this.passSamples.fill(0);
  }

  /** Allocates; call only when reporting, never inside the render loop. */
  snapshot(): DiagnosticsSnapshot {
    const counts = {} as Record<DiagnosticName, number>;
    for (let i = 0; i < DIAGNOSTIC_NAMES.length; i++) counts[DIAGNOSTIC_NAMES[i]] = this.counters[i];
    const passes = {} as Record<PassName, PassCost>;
    for (let i = 0; i < PASS_NAMES.length; i++) {
      const samples = this.passSamples[i];
      passes[PASS_NAMES[i]] = { samples, lastMs: this.passLast[i], meanMs: samples ? this.passSum[i] / samples : 0 };
    }
    return { ...counts, passes };
  }
}
