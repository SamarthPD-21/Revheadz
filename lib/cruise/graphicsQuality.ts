import type { Settings } from "../../components/cruise/settings";

export type Tier = "low" | "medium" | "high" | "ultra";
/** A visual feature follows the quality tier, or stays off. */
export type FeatureChoice = "auto" | "off";

export interface QualityFeatures {
  surfaceDetail: "basic" | "standard" | "high";
  planarReflections: "off" | "half";
  volumetrics: "off" | "quarter" | "quarter-enhanced";
  colorGrade: "off" | "lighting" | "fused";
  bloom: "off" | "compact" | "standard" | "enhanced";
}

/** What "auto" means on each tier. */
export const TIERS: Record<Tier, QualityFeatures> = {
  low: { surfaceDetail: "basic", planarReflections: "off", volumetrics: "off", colorGrade: "lighting", bloom: "off" },
  medium: { surfaceDetail: "standard", planarReflections: "off", volumetrics: "off", colorGrade: "lighting", bloom: "compact" },
  high: { surfaceDetail: "high", planarReflections: "off", volumetrics: "quarter", colorGrade: "fused", bloom: "standard" },
  ultra: { surfaceDetail: "high", planarReflections: "half", volumetrics: "quarter-enhanced", colorGrade: "fused", bloom: "enhanced" },
};

/** The longest a frame may take at 60 a second, and the part of it the GPU should aim to use (ms). */
export const FRAME_CEILING_MS = 1000 / 60;
export const GPU_BUDGET_MS = 14.5;

/** An automatic addition needs a measured GPU time that leaves room for what it costs. */
export function hasHeadroom(gpuP95: number | null, costMs: number): boolean {
  return gpuP95 !== null && gpuP95 + costMs <= GPU_BUDGET_MS;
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
    surfaceDetail: s.surfaceDetail === "off" ? "basic" : auto.surfaceDetail,
    planarReflections: s.planarReflections === "off" ? "off" : auto.planarReflections,
    volumetrics: s.volumetrics === "off" ? "off" : auto.volumetrics,
    colorGrade: s.colorGrade === "off" ? "off" : auto.colorGrade,
    bloom: !s.bloom ? "off" : auto.bloom === "off" ? "compact" : auto.bloom,
  };
}
