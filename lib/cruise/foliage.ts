import { smoothstep } from "./noise";

/** Maximum foliage displacement (metres) used for culling bounds and tests. */
export const MAX_FOLIAGE_DISPLACEMENT = 1.35;
/** Bounds padding for swaying plants (must cover actual maximum displacement). */
export const FOLIAGE_BOUNDS_MARGIN = 4.5;
/** The sun's clear-noon intensity: leaves let light through in proportion to the sun against this. */
export const NOON_SUN_INTENSITY = 3.4;

// Leaf light, shared by the near meshes and the far cards so neither side of the switch is brighter.
const TRANSMISSION = 0.85;
const WRAP = 0.18;
const RAIN_TRANSMISSION = 0.45;
const RAIN_DARKEN = 0.22;
const NIGHT_DIRECT = 0.28;
const NIGHT_INDIRECT = 0.45;
const FLUTTER_CALM = 0.35;
const FLUTTER_GUST = 0.65;

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

export interface WindSample {
  gust: number;
  sway: number;
  flutter: number;
}

/** Deterministic travelling gust field in [0, 1]. */
export function windGust(time: number, x: number, z: number, dirX = 0.82, dirZ = 0.57, quality = 1): number {
  const d1 = x * dirX + z * dirZ;
  const d2 = x * -dirZ + z * dirX;
  const slow = 0.5 + 0.5 * Math.sin(d1 * 0.018 + time * 0.55);
  const fast = quality >= 0.5 ? 0.5 + 0.5 * Math.sin(d2 * 0.041 - time * 1.25 + 1.7) : 0.5;
  const travel = 0.5 + 0.5 * Math.sin(d1 * 0.006 - time * 0.22);
  return smoothstep(0.15, 0.95, slow * 0.6 + fast * 0.2 + travel * 0.2);
}

/** Bounded wind offset factor for a point above an anchor. 0 at/below anchor. */
export function windSwayFactor(y: number, anchor: number, amount: number, wind: number, gust: number): number {
  const bend = Math.max(0, y - anchor);
  return Math.min(MAX_FOLIAGE_DISPLACEMENT, bend * amount * wind * (0.72 + 0.55 * gust));
}

/** Inexpensive leaf flutter anchored at branch bases (0 at/below anchor). */
export function leafFlutter(y: number, anchor: number, time: number, phase: number, gust: number, amount = 0.03): number {
  const bend = Math.max(0, y - anchor);
  return bend * amount * (FLUTTER_CALM + FLUTTER_GUST * gust) * Math.sin(time * 7.4 + phase * 2.3 + y * 1.7);
}

/** Leaf transmission strength, as in `foliageShade`; `back` is how squarely the leaf is backlit and viewed. */
export function foliageTransmission(back: number, sunLit: number, occlusion: number, wet: number, night: number, quality: number): number {
  if (quality < 0.5) return 0;
  return TRANSMISSION * clamp01(back) * Math.max(0, sunLit) * occlusion * (1 - RAIN_TRANSMISSION * clamp01(wet)) * (1 - clamp01(night));
}

/** How much rain darkens a tree's albedo. */
export function wetFoliageScale(wet: number): number {
  return 1 - RAIN_DARKEN * clamp01(wet);
}

/** Season row in the 8-row atlas, as the card vertex shader picks it. */
export function impostorSeasonRow(season: number, variety: number): number {
  const clampedSeason = Math.max(0, Math.min(3, Math.round(season)));
  const v = variety ? 1 : 0;
  return 7 - (clampedSeason * 2 + v);
}

/**
 * Wind shared by the colour and shadow passes. `dir` is the world's wind direction and the offset comes out
 * in world axes; `foliageToLocal` turns it into an instance's own, so every plant leans the same way.
 */
export const FOLIAGE_GLSL = /* glsl */ `
vec2 foliagePerp(vec2 d) { return vec2(-d.y, d.x); }
float foliageGust(vec2 worldXZ, float time, vec2 dir, float quality) {
  vec2 perp = foliagePerp(dir);
  float d1 = dot(worldXZ, dir);
  float d2 = dot(worldXZ, perp);
  float slow = 0.5 + 0.5 * sin(d1 * 0.018 + time * 0.55);
  float fast = quality >= 0.5 ? (0.5 + 0.5 * sin(d2 * 0.041 - time * 1.25 + 1.7)) : 0.5;
  float travel = 0.5 + 0.5 * sin(d1 * 0.006 - time * 0.22);
  return smoothstep(0.15, 0.95, slow * 0.60 + fast * 0.20 + travel * 0.20);
}
vec3 foliageWindOffset(vec3 local, vec3 worldPos, float time, float wind, vec2 dir, float amount, float fromY, float flutterAmount, float quality) {
  float bend = max(0.0, local.y - fromY);
  if (bend <= 0.0) return vec3(0.0);
  float phase = worldPos.x * 0.13 + worldPos.z * 0.09;
  float gust = foliageGust(worldPos.xz, time, dir, quality);
  float strength = wind * (0.72 + 0.55 * gust);
  float sway = sin(time * 1.25 + phase + dot(worldPos.xz, dir) * 0.015) * bend * amount * strength;
  float detail = sin(time * 2.6 + phase * 1.7 - dot(worldPos.xz, dir) * 0.035) * bend * amount * 0.35 * strength;
  float second = quality >= 0.5 ? detail : detail * 0.25;
  float flutter = (flutterAmount > 0.0 && quality >= 1.5) ? sin(time * 7.4 + phase * 2.3 + local.y * 1.7) * bend * flutterAmount * (${FLUTTER_CALM} + ${FLUTTER_GUST} * gust) : 0.0;
  vec2 perp = foliagePerp(dir);
  vec3 offset;
  offset.x = sway * dir.x + second * dir.x * 0.6 + flutter * perp.x * 0.35;
  offset.z = sway * dir.y + second * dir.y * 0.6 + flutter * perp.y * 0.35;
  offset.y = -abs(sway + second) * 0.04;
  return offset;
}
vec3 foliageToLocal(vec3 offset, vec3 axisX, vec3 axisZ) {
  vec2 x = axisX.xz / max(length(axisX.xz), 0.0001);
  vec2 z = axisZ.xz / max(length(axisZ.xz), 0.0001);
  return vec3(dot(x, offset.xz), offset.y, dot(z, offset.xz));
}
`;

/**
 * Tree light shared by the near meshes and the far cards. `height` is metres above the root, `leaf` is 1
 * where light can pass through and 0 on bark, and `viewDirW` points from the surface to the camera.
 */
export const FOLIAGE_LIGHT_GLSL = /* glsl */ `
float foliageOcclusion(float height) { return mix(0.42, 1.0, clamp(height / 7.0, 0.0, 1.0)); }
float foliageWet(float rain) { return 1.0 - ${RAIN_DARKEN} * clamp(rain, 0.0, 1.0); }
void foliageShade(inout vec3 direct, inout vec3 indirect, vec3 albedo, vec3 sunColor, vec3 sunDir, vec3 normalW, vec3 viewDirW, float leaf, float occlusion, float night, float rain, float quality) {
  float dark = clamp(night, 0.0, 1.0);
  float back = clamp(dot(-normalW, sunDir), 0.0, 1.0) * clamp(dot(-viewDirW, sunDir), 0.0, 1.0);
  float transmission = quality >= 0.5 ? ${TRANSMISSION} * back * occlusion * (1.0 - ${RAIN_TRANSMISSION} * clamp(rain, 0.0, 1.0)) * (1.0 - dark) : 0.0;
  float wrapLift = ${WRAP} * clamp(-dot(normalW, sunDir), 0.0, 1.0) * (1.0 - 0.5 * dark);
  direct += albedo * sunColor * (transmission + wrapLift) * leaf;
  direct *= mix(1.0, ${NIGHT_DIRECT}, dark);
  indirect *= (0.85 + 0.15 * occlusion) * mix(1.0, ${NIGHT_INDIRECT}, dark);
}
`;
