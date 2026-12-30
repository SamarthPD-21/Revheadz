/** The shader side of lib/cruise/surfaceRelief: the march and where the road and ground use it. */
import { MAX_RELIEF_STEPS, RELIEF_DEPTH, RELIEF_FADE_FROM, RELIEF_GRAZE } from "../../lib/cruise/surfaceRelief";

const f = (v: number) => v.toFixed(4);

/** `uRelief`: fewest steps, most steps, reach (m, 0 is off). Heights are read from alpha. */
export const PARALLAX_DECLARATIONS = `
uniform vec3 uRelief;
float reliefFade(float dist, float facing) {
  if (uRelief.z <= 0.0 || dist >= uRelief.z) return 0.0;
  return (1.0 - smoothstep(uRelief.z * ${f(RELIEF_FADE_FROM)}, uRelief.z, dist)) * smoothstep(${f(RELIEF_GRAZE[0])}, ${f(RELIEF_GRAZE[1])}, facing);
}
vec2 reliefMarch(sampler2D heights, vec2 uv, vec2 shift, vec2 dx, vec2 dy, float facing) {
  float steps = floor(mix(uRelief.y, uRelief.x, clamp(facing, 0.0, 1.0)) + 0.5);
  float depth = 0.0, previous = 0.0;
  float hollow = 1.0 - textureGrad(heights, uv, dx, dy).a;
  float before = hollow;
  for (int i = 0; i < ${MAX_RELIEF_STEPS}; i++) {
    if (float(i) >= steps || depth >= hollow) break;
    previous = depth;
    before = hollow - depth;
    depth += 1.0 / steps;
    hollow = 1.0 - textureGrad(heights, uv + shift * depth, dx, dy).a;
  }
  float after = hollow - depth;
  float t = before - after > 1e-5 ? clamp(before / (before - after), 0.0, 1.0) : 0.0;
  return uv + shift * mix(previous, depth, t);
}`;

export interface RoadRelief {
  markings: boolean;
  kerbTiles: readonly [number, number];
  cobbleTiles: readonly [number, number];
  /** The kerb's and cobbles' extent in road u, mirrored. */
  band: readonly [number, number];
}

/**
 * Stands in for the road's map lookup. Leaves `roadUv`, `kerbUv` and `cobbleUv` (displaced where
 * there is relief) and their gradients. The lanes and their paint are never moved.
 */
export const roadReliefBlock = ({ markings, kerbTiles, cobbleTiles, band }: RoadRelief): string => `
float roadPaint = ${markings ? "smoothstep(0.0, 0.08, texture2D(uSurfaceMarkings, vMapUv).r)" : "0.0"};
vec2 roadUv = vMapUv;
vec2 roadDx = dFdx(vMapUv), roadDy = dFdy(vMapUv);
vec2 kerbUv = vMapUv * vec2(${f(kerbTiles[0])}, ${f(kerbTiles[1])});
vec2 kerbDx = dFdx(kerbUv), kerbDy = dFdy(kerbUv);
vec2 cobbleUv = vMapUv * vec2(${f(cobbleTiles[0])}, ${f(cobbleTiles[1])});
vec2 cobbleDx = dFdx(cobbleUv), cobbleDy = dFdy(cobbleUv);
{
  vec3 reliefNormal = normalize(vNormal);
  vec3 reliefView = normalize(vViewPosition);
  float facing = dot(reliefView, reliefNormal);
  float keep = reliefFade(length(vViewPosition), facing) * (1.0 - roadPaint)
    * (1.0 - 0.85 * step(2.5, uSurfaceSeason)) * (1.0 - 0.85 * smoothstep(0.35, 1.0, uReliefWet));
  float side = min(vMapUv.x, 1.0 - vMapUv.x);
  // derivatives are only defined outside the branch
  mat3 frame = surfaceFrame(-vViewPosition, reliefNormal, vMapUv);
  if (keep > 0.0 && side < ${f(band[1])}) {
    // metres of sideways travel for each metre of depth, along u and v
    vec2 slide = -vec2(dot(reliefView, normalize(frame[0])), dot(reliefView, normalize(frame[1]))) / max(facing, 0.35) * keep;
    bool inBand = side > ${f(band[0])};
    if (inBand && vKerb > 0.5) {
      kerbUv = reliefMarch(uSurfaceKerb, kerbUv, slide * ${f(RELIEF_DEPTH.kerb / 0.6)}, kerbDx, kerbDy, facing);
    } else if (inBand && vCobble > 0.5) {
      cobbleUv = reliefMarch(uSurfaceCobble, cobbleUv, slide * ${f(RELIEF_DEPTH.cobble / 1.2)}, cobbleDx, cobbleDy, facing);
    } else {
      // loose gravel, easing out before the tarmac's edge
      vec2 shift = slide * vec2(${f(RELIEF_DEPTH.gravel / 10.5)}, ${f(RELIEF_DEPTH.gravel / 12)}) * (1.0 - smoothstep(0.088, 0.097, side));
      roadUv = reliefMarch(uSurfaceDetail, vMapUv, shift, roadDx, roadDy, facing);
      roadUv.x = vMapUv.x < 0.5 ? clamp(roadUv.x, 0.0, max(vMapUv.x, 0.097)) : clamp(roadUv.x, min(vMapUv.x, 0.903), 1.0);
    }
  }
}
#ifdef USE_MAP
  diffuseColor *= textureGrad(map, roadUv, roadDx, roadDy);
#endif`;

/**
 * Sets `reliefGround`, the world position the ground's maps are read at: shifted along the dominant
 * projection plane on rock faces and on the road's gravel. Collision and outline are untouched.
 */
export const TERRAIN_RELIEF = `
vec3 reliefGround = vGround;
if (uSurface.x > 0.5 && dist < uRelief.z) {
  vec3 n = normalize(vSlope);
  vec3 view = (cameraPosition - vGround) / max(dist, 0.001);
  float facing = dot(view, n);
  vec3 a = abs(n);
  // fades out before the projection changes plane, so no seam shows
  float largest = max(a.x, max(a.y, a.z));
  float margin = largest - (a.x + a.y + a.z - largest - min(a.x, min(a.y, a.z)));
  float snowLies = step(2.5, uSeason) * smoothstep(0.45, 0.88, a.y);
  float rock = smoothstep(0.4, 0.8, stone);
  // the road's loose gravel, as the tyres classify it
  float gravel = (1.0 - smoothstep(1.8, 5.0, vVerge)) * step(0.0, vVerge) * (1.0 - smoothstep(0.0, 0.4, stone));
  float keep = reliefFade(dist, facing) * smoothstep(0.02, 0.2, margin) * (1.0 - 0.85 * snowLies) * (1.0 - 0.85 * smoothstep(0.35, 1.0, uRoadWet));
  float amount = max(rock, gravel);
  if (keep * amount > 0.001) {
    float scale = rock > gravel ? 5.5 : 1.6;
    float deep = rock > gravel ? ${f(RELIEF_DEPTH.rock)} : ${f(RELIEF_DEPTH.gravel)};
    vec3 slide = -view / max(facing, 0.35) * deep * keep * amount / scale;
    if (a.y >= a.x && a.y >= a.z) {
      vec2 uv = vGround.xz / scale;
      reliefGround.xz += (reliefMarch(uSurfaceTile, uv, slide.xz, gx.xz / scale, gy.xz / scale, facing) - uv) * scale;
    } else if (a.x >= a.z) {
      vec2 uv = vGround.zy / scale;
      reliefGround.zy += (reliefMarch(uSurfaceTile, uv, slide.zy, gx.zy / scale, gy.zy / scale, facing) - uv) * scale;
    } else {
      vec2 uv = vGround.xy / scale;
      reliefGround.xy += (reliefMarch(uSurfaceTile, uv, slide.xy, gx.xy / scale, gy.xy / scale, facing) - uv) * scale;
    }
  }
}`;
