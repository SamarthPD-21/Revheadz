import type { Settings } from "../../components/cruise/settings";

export type Tier = "low" | "medium" | "high" | "ultra";
/** A visual feature follows the quality tier, or stays off. */
export type FeatureChoice = "auto" | "off";

/** A static map, a lit flat layer, or a raymarched slab at a quarter or half of the frame. */
export type CloudQuality = "dome" | "layered" | "quarter" | "half";

export interface QualityFeatures {
  clouds: CloudQuality;
  surfaceDetail: "basic" | "standard" | "high";
  planarReflections: "off" | "half";
  volumetrics: "off" | "quarter" | "quarter-enhanced";
  colorGrade: "off" | "lighting" | "fused";
  bloom: "off" | "compact" | "standard" | "enhanced";
}

/** What "auto" means on each tier. */
export const TIERS: Record<Tier, QualityFeatures> = {
  low: { clouds: "dome", surfaceDetail: "basic", planarReflections: "off", volumetrics: "off", colorGrade: "lighting", bloom: "off" },
  medium: { clouds: "layered", surfaceDetail: "standard", planarReflections: "off", volumetrics: "off", colorGrade: "lighting", bloom: "compact" },
  high: { clouds: "quarter", surfaceDetail: "high", planarReflections: "half", volumetrics: "quarter", colorGrade: "fused", bloom: "standard" },
  ultra: { clouds: "half", surfaceDetail: "high", planarReflections: "half", volumetrics: "quarter-enhanced", colorGrade: "fused", bloom: "enhanced" },
};

/** The longest a frame may take at 60 a second, and the part of it the GPU should aim to use (ms). */
export const FRAME_CEILING_MS = 1000 / 60;
export const GPU_BUDGET_MS = 14.5;

/** The scene target always asks for 4x multisampling where the device supports it; it is never a quality lever. */
export const SCENE_MSAA = 4;

/** An automatic addition needs a measured GPU time that leaves room for what it costs. */
export function hasHeadroom(gpuP95: number | null, costMs: number): boolean {
  return gpuP95 !== null && Number.isFinite(gpuP95) && gpuP95 + costMs <= GPU_BUDGET_MS;
}

export type EffectJob = keyof QualityFeatures;

/**
 * Typed policy for one optional effect. `active` marks the effects that are finished and may be
 * governed automatically; an unfinished effect stays inactive until its own job turns it on.
 * `costMs` is the measured GPU cost used for headroom checks, and `floor` is the value the
 * automatic governor falls back to. Multisampling is deliberately absent: it is never reduced.
 */
export interface EffectPolicy {
  job: EffectJob;
  active: boolean;
  adaptive: boolean;
  costMs: number;
  floor: string;
}

export const EFFECT_POLICIES: Record<EffectJob, EffectPolicy> = {
  clouds: { job: "clouds", active: true, adaptive: false, costMs: 0.9, floor: "dome" },
  surfaceDetail: { job: "surfaceDetail", active: true, adaptive: false, costMs: 0.6, floor: "basic" },
  planarReflections: { job: "planarReflections", active: true, adaptive: true, costMs: 2.2, floor: "off" },
  volumetrics: { job: "volumetrics", active: true, adaptive: false, costMs: 1.5, floor: "off" },
  colorGrade: { job: "colorGrade", active: true, adaptive: false, costMs: 0.3, floor: "lighting" },
  bloom: { job: "bloom", active: true, adaptive: false, costMs: 0.5, floor: "compact" },
};

/** Effects the governor may lower now: active, adaptive, and not left inactive as unfinished work. */
export const ADAPTIVE_JOBS: readonly EffectJob[] = (Object.keys(EFFECT_POLICIES) as EffectJob[]).filter(
  (job) => EFFECT_POLICIES[job].active && EFFECT_POLICIES[job].adaptive,
);

/** Hysteresis: wait before lowering and wait longer with measured headroom before restoring. */
export const GOVERNOR = {
  reduceAfterMs: GPU_BUDGET_MS,
  restoreBelowMs: GPU_BUDGET_MS - 2,
  lowerAfterS: 1,
  restoreAfterS: 3,
} as const;

/**
 * Automatic reductions for optional effects. It only acts on a measured GPU time, lowers an effect
 * after sustained pressure, and restores it only after sustained measured headroom. Missing GPU
 * measurements leave every choice as it was. Fixed-size state, safe to sample every frame.
 */
export class FeatureGovernor {
  readonly jobs: readonly EffectJob[];
  private readonly pressure: Float64Array;
  private readonly calm: Float64Array;
  private readonly lowered: Uint8Array;
  private state = 0;

  constructor(jobs: readonly EffectJob[] = ADAPTIVE_JOBS) {
    this.jobs = jobs.filter((job) => EFFECT_POLICIES[job]?.active && EFFECT_POLICIES[job]?.adaptive);
    this.pressure = new Float64Array(this.jobs.length);
    this.calm = new Float64Array(this.jobs.length);
    this.lowered = new Uint8Array(this.jobs.length);
  }

  /** Bitmask of jobs currently held at their floor value. */
  get mask(): number {
    return this.state;
  }

  isLowered(job: EffectJob): boolean {
    const i = this.jobs.indexOf(job);
    return i >= 0 && this.lowered[i] === 1;
  }

  /**
   * Records a measured GPU time (ms), latest or p95, over `dt` seconds. Pass null/NaN where the
   * device cannot time the GPU: no choice changes without a measurement.
   */
  sample(gpuMs: number | null, dt: number): number {
    const known = gpuMs !== null && Number.isFinite(gpuMs) && gpuMs > 0;
    if (!known || !(dt > 0)) {
      this.pressure.fill(0);
      this.calm.fill(0);
      return this.state;
    }
    let mask = 0;
    for (let i = 0; i < this.jobs.length; i++) {
      const policy = EFFECT_POLICIES[this.jobs[i]];
      if (!this.lowered[i]) {
        this.calm[i] = 0;
        if (gpuMs >= GOVERNOR.reduceAfterMs) {
          this.pressure[i] += dt;
          if (this.pressure[i] >= GOVERNOR.lowerAfterS) {
            this.lowered[i] = 1;
            this.pressure[i] = 0;
          }
        } else this.pressure[i] = 0;
      } else {
        this.pressure[i] = 0;
        const room = gpuMs <= GOVERNOR.restoreBelowMs && hasHeadroom(gpuMs, policy.costMs);
        if (room) {
          this.calm[i] += dt;
          if (this.calm[i] >= GOVERNOR.restoreAfterS) {
            this.lowered[i] = 0;
            this.calm[i] = 0;
          }
        } else this.calm[i] = 0;
      }
      if (this.lowered[i]) mask |= 1 << i;
    }
    this.state = mask;
    return this.state;
  }

  reset(): void {
    this.pressure.fill(0);
    this.calm.fill(0);
    this.lowered.fill(0);
    this.state = 0;
  }
}

/** Applies a governor's lowered choices to resolved features; the tier and all other effects stay. */
export function applyGovernor(features: QualityFeatures, governor: FeatureGovernor): QualityFeatures {
  const out = { ...features };
  for (let i = 0; i < governor.jobs.length; i++) {
    if (!governor.isLowered(governor.jobs[i])) continue;
    const job = governor.jobs[i];
    Object.assign(out, { [job]: EFFECT_POLICIES[job].floor });
  }
  return out;
}

const ORDER: Tier[] = ["low", "medium", "high", "ultra"];
const BY_DISTANCE: Record<Settings["distance"], number> = { near: 0, medium: 1, far: 2, extreme: 3 };

/** The distance sets the tier; turning shadows off or thinning the planting each take it down a step. */
export function resolveQuality(s: Settings): QualityFeatures & { tier: Tier } {
  const step = BY_DISTANCE[s.distance] - Number(s.shadows === "off") - Number(s.vegetation === "low");
  const tier = ORDER[Math.max(0, step)] ?? "medium";
  const auto = TIERS[tier];
  return {
    tier,
    clouds: auto.clouds,
    surfaceDetail: s.surfaceDetail === "off" ? "basic" : auto.surfaceDetail,
    planarReflections: s.planarReflections === "off" ? "off" : auto.planarReflections,
    volumetrics: s.volumetrics === "off" ? "off" : auto.volumetrics,
    colorGrade: s.colorGrade === "off" ? "off" : auto.colorGrade,
    bloom: !s.bloom ? "off" : auto.bloom === "off" ? "compact" : auto.bloom,
  };
}
