import * as THREE from "three";
import {
  DETAIL_KINDS, FADE_FROM, NOMINAL_ROUGHNESS, RELIEF, ROUGHNESS, SNOW_BURIES, SURFACE_TIERS,
  albedoSlices, buildDetail, buildGround, buildRoadAlbedo, detailSlices, type DetailKind, type SurfaceTier,
} from "../../lib/cruise/surfaceNoise";
import { COBBLE_TILE_M, RELIEF_TIERS } from "../../lib/cruise/surfaceRelief";
import { PARALLAX_DECLARATIONS, roadReliefBlock } from "./surfaceParallax";

/** 0: baked albedo only (no extra texture fetch). 1: 256×512 road, 128² props. 2: 512×1024, 256². */
export type DetailTier = 0 | 1 | 2;

export const detailTier = (ring: number): DetailTier => (ring <= 3 ? 0 : ring === 4 ? 1 : 2);

export const ALBEDO_WIDTH = 512;
export const ALBEDO_HEIGHT = 1024;

const SIZE: Record<1 | 2, { road: [number, number]; prop: [number, number]; ground: number }> = {
  1: { road: [256, 512], prop: [128, 128], ground: SURFACE_TIERS.medium.size },
  2: { road: [512, 1024], prop: [256, 256], ground: SURFACE_TIERS.high.size },
};

/** Albedo change per unit of roughness away from nominal: pits and checks are darker, bright spangles smoother. */
const PROP_TINT: Record<Exclude<DetailKind, "road">, number> = { concrete: -0.9, metal: -0.6, timber: -0.8, cobble: -0.8 };

export interface DetailOptions {
  /** Road: wetness 0..1; standing water flattens the relief. */
  wet?: { value: number };
  /** Props: tiles a metre. Meshes carry uv in metres; instanced boxes are measured from their size. */
  scale?: number;
  /** Road: index into SEASONS; snow lies over the detail. */
  season?: { value: number };
  /** Road: this road's marking mask (white paint on black, the road's own uv); paint takes no detail. */
  markings?: THREE.Texture;
}

/** The concrete shoulder kerb: its extent in road u (mirrored on both sides) and its colour. */
const KERB_U = [0.075, 0.098] as const;
const KERB_COLOUR = new THREE.Color().setRGB(134 / 255, 132 / 255, 122 / 255, THREE.SRGBColorSpace);
/** Concrete tiles across a unit of road u (20 m of shoulder) and along a unit of v (12 m), 0.6 m each. */
const KERB_TILES = [20 / 0.6, 12 / 0.6] as const;
/** Cobble tiles across a unit of road u and along a unit of v. */
const COBBLE_TILES = [10.5 / COBBLE_TILE_M, 12 / COBBLE_TILE_M] as const;
const COBBLE_COLOUR = new THREE.Color().setRGB(118 / 255, 112 / 255, 102 / 255, THREE.SRGBColorSpace);
const glsl = (c: THREE.Color) => `vec3(${c.toArray().map((v) => v.toFixed(4)).join(", ")})`;

const FRAME = `
  uniform sampler2D uSurfaceDetail;
  mat3 surfaceFrame(vec3 eye, vec3 n, vec2 uv) {
    vec3 q0 = dFdx(eye), q1 = dFdy(eye);
    vec2 st0 = dFdx(uv), st1 = dFdy(uv);
    vec3 q1perp = cross(q1, n), q0perp = cross(n, q0);
    vec3 t = q1perp * st0.x + q0perp * st1.x;
    vec3 b = q1perp * st0.y + q0perp * st1.y;
    float det = max(dot(t, t), dot(b, b));
    float unit = det == 0.0 ? 0.0 : inversesqrt(det);
    return mat3(t * unit, b * unit, n);
  }`;

const bend = (sample: string, uv: string, strength: string) => `
  {
    vec2 bent = (${sample}.rg * 2.0 - 1.0) * (${strength});
    vec3 detailNormal = vec3(bent, sqrt(max(0.0, 1.0 - dot(bent, bent))));
    normal = normalize(surfaceFrame(-vViewPosition, normal, ${uv}) * detailNormal);
  }`;

function data(width: number, height: number, pixels: Uint8Array<ArrayBuffer>, wrapS: THREE.Wrapping, anisotropy: number): THREE.DataTexture {
  const t = new THREE.DataTexture(pixels, width, height, THREE.RGBAFormat);
  t.colorSpace = THREE.NoColorSpace;
  t.wrapS = wrapS;
  t.wrapT = THREE.RepeatWrapping;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.anisotropy = anisotropy;
  t.needsUpdate = true;
  return t;
}

/**
 * The generated surface maps and the shader hooks that read them. One set is shared by every
 * material; it is built a slice at a time and rebuilt only when the tier changes.
 */
export class SurfaceDetail {
  private tier: DetailTier = 1;
  private builtTier: DetailTier = 0;
  private readonly flat = {} as Record<DetailKind, THREE.DataTexture>;
  private readonly uniforms = {} as Record<DetailKind, { value: THREE.DataTexture }>;
  private readonly materials = new Set<THREE.Material>();
  private readonly flatGround = data(1, 1, new Uint8Array([128, 128, 128, 255]), THREE.RepeatWrapping, 1);
  /** The ground's packed tile: flat until built, and on the lowest tier. */
  readonly ground: { value: THREE.DataTexture } = { value: this.flatGround };
  private albedoWork: Generator<void, void> | null = null;
  private albedoLeft = 0;
  private detailWork: Generator<void, void> | null = null;
  private detailLeft = 0;
  /** Fewest and most parallax steps, and their reach (m). A zero reach turns the march off. */
  readonly relief = { value: new THREE.Vector3() };
  private reliefReach = 0;

  /** `repaint`: each lays the road's generated base colour under its own markings. */
  constructor(private readonly anisotropy: number, repaint: ((base: Uint8ClampedArray) => void)[] = []) {
    for (const kind of DETAIL_KINDS) {
      const pixel = new Uint8Array([128, 128, Math.round(NOMINAL_ROUGHNESS[kind] * 255), 255]);
      this.flat[kind] = data(1, 1, pixel, THREE.ClampToEdgeWrapping, 1);
      this.uniforms[kind] = { value: this.flat[kind] };
    }
    if (repaint.length) {
      this.albedoWork = this.buildAlbedo(repaint);
      this.albedoLeft = albedoSlices(ALBEDO_HEIGHT) + repaint.length;
    }
    this.queue();
  }

  /** Slices still to build (0: everything wanted is ready). */
  get pending(): number {
    return this.albedoLeft + this.detailLeft;
  }

  /** The built maps, road first; none on the lowest tier or before the first build ends. */
  textures(): THREE.DataTexture[] {
    return this.builtTier ? [...DETAIL_KINDS.map((kind) => this.uniforms[kind].value), this.ground.value] : [];
  }

  /** At least one slice, then more until `budgetMs` is spent. */
  step(budgetMs: number): void {
    const start = performance.now();
    while (this.albedoWork || this.detailWork) {
      if (this.albedoWork) {
        if (this.albedoWork.next().done) {
          this.albedoWork = null;
          this.albedoLeft = 0;
        } else this.albedoLeft = Math.max(1, this.albedoLeft - 1);
      } else if (this.detailWork!.next().done) {
        this.detailWork = null;
        this.detailLeft = 0;
      } else this.detailLeft = Math.max(1, this.detailLeft - 1);
      if (performance.now() - start >= budgetMs) return;
    }
  }

  setTier(tier: DetailTier): void {
    if (tier === this.tier) return;
    const wasOn = this.tier > 0;
    this.tier = tier;
    this.queue();
    if (tier === 0) this.free();
    if (tier > 0 !== wasOn) for (const material of this.materials) material.needsUpdate = true;
  }

  setRelief(tier: SurfaceTier): void {
    const { min, max, reach } = RELIEF_TIERS[tier];
    this.reliefReach = reach;
    this.relief.value.set(min, max, reach);
  }

  /** Flattens the relief while a mirrored pass draws, without a recompile. */
  holdRelief(held: boolean): void {
    this.relief.value.z = held ? 0 : this.reliefReach;
  }

  apply(material: THREE.MeshStandardMaterial, kind: DetailKind, options: DetailOptions = {}): void {
    this.materials.add(material);
    const compile = material.onBeforeCompile;
    const key = material.customProgramCacheKey();
    const scale = options.scale ?? 1;
    material.customProgramCacheKey = () => `${key}:surface:${kind}:${scale}:${!!options.markings}:${this.tier > 0}`;
    material.onBeforeCompile = (shader, renderer) => {
      compile.call(material, shader, renderer);
      if (kind === "road") this.hookKerb(shader, options);
      if (this.tier === 0) return;
      shader.uniforms.uSurfaceDetail = this.uniforms[kind];
      if (kind === "road") this.hookRoad(shader, options);
      else this.hookProp(shader, kind, scale);
    };
  }

  dispose(): void {
    this.albedoWork = this.detailWork = null;
    this.albedoLeft = this.detailLeft = 0;
    this.free();
    for (const kind of DETAIL_KINDS) this.flat[kind].dispose();
    this.flatGround.dispose();
    this.materials.clear();
  }

  /**
   * The kerb's colour, on every tier. `kerbBlend` is a road vertex attribute easing from 0 to 1
   * onto the highway, so the band never starts at a mesh boundary (absent, it reads 0).
   */
  private hookKerb(shader: THREE.WebGLProgramParametersWithUniforms, options: DetailOptions): void {
    shader.uniforms.uBankSeason = options.season ?? { value: 1 };
    const [from, to] = KERB_U;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float kerbBlend; attribute float bankBlend; varying float vBank;\nvarying float vKerb;\nattribute float cobbleBlend; varying float vCobble;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvKerb = kerbBlend; vBank = bankBlend; vCobble = cobbleBlend;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vKerb; varying float vBank; uniform float uBankSeason; varying float vCobble;")
      .replace("#include <map_fragment>", `#include <map_fragment>
        float shoulderSide = min(vMapUv.x, 1.0 - vMapUv.x);
        float bandEdge = max(fwidth(shoulderSide), 1e-5);
        // Break up the outer gravel with filtered patches along the shoulder.
        float bankAlong = vMapUv.y * 12.0 + vMapUv.x * 17.0;
        float bankResolved = 1.0 - smoothstep(0.18, 0.72, fwidth(bankAlong));
        float bankWidth = 0.031 + bankResolved * (0.012 * sin(bankAlong * 1.7) + 0.009 * sin(bankAlong * 4.3));
        float bankNoise = 0.11 * sin(bankAlong * 13.7 + sin(bankAlong * 7.1)) * (1.0 - smoothstep(0.05, 0.16, fwidth(bankAlong)));
        float bank = vBank * (1.0 - smoothstep(0.06, 0.09, shoulderSide)) * (1.0 - smoothstep(bankWidth - 0.019 - bandEdge, bankWidth + 0.019 + bandEdge, shoulderSide + bankNoise * 0.14));
        vec3 bankTint = uBankSeason > 2.5 ? vec3(0.56, 0.62, 0.66) :
          (uBankSeason > 1.5 ? vec3(0.21, 0.115, 0.036) : vec3(0.123, 0.148, 0.048));
        diffuseColor.rgb = mix(diffuseColor.rgb, bankTint * (0.9 + bankNoise * 2.0), bank * 0.88);
        float kerb = vKerb * clamp((shoulderSide - ${from}) / bandEdge + 0.5, 0.0, 1.0) * clamp((${to} - shoulderSide) / bandEdge + 0.5, 0.0, 1.0);
        // a 24 mm joint every 2 m, fading out as it falls below a pixel
        float kerbAlong = vMapUv.y * 12.0;
        float alongEdge = max(fwidth(kerbAlong), 1e-4);
        float joint = clamp((0.012 - abs(fract(kerbAlong * 0.5 + 0.5) - 0.5) * 2.0) / alongEdge + 0.5, 0.0, 1.0) * min(1.0, 0.024 / alongEdge);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * vec3(${KERB_COLOUR.toArray().map((c) => c.toFixed(4)).join(", ")}) * (1.0 - 0.55 * joint), 0.82 * kerb);
        // the cobbled drainage strip, in the kerb's band where there is no kerb
        float cobble = vCobble * (1.0 - vKerb) * clamp((shoulderSide - ${from}) / bandEdge + 0.5, 0.0, 1.0) * clamp((${to} - shoulderSide) / bandEdge + 0.5, 0.0, 1.0);
        ${this.tier === 0 ? `vec2 sett = vMapUv * vec2(${(10.5 / 0.2).toFixed(2)}, ${(12 / 0.15).toFixed(2)});
        float settResolved = 1.0 - smoothstep(0.2, 0.7, max(fwidth(sett.x), fwidth(sett.y)));
        if (cobble > 0.0) {
          sett.x += mod(floor(sett.y), 2.0) * 0.5;
          float settTone = fract(sin(dot(floor(sett), vec2(12.9898, 78.233))) * 43758.5453);
          vec2 settEdge = min(fract(sett), 1.0 - fract(sett));
          float settStone = mix(0.85, smoothstep(0.02, 0.14, min(settEdge.x, settEdge.y)), settResolved);
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * ${glsl(COBBLE_COLOUR)} * (0.55 + 0.45 * settStone) * (1.0 + (settTone - 0.5) * 0.35 * settResolved), cobble);
        }` : `if (cobble > 0.0) {
          vec4 sett = textureGrad(uSurfaceCobble, cobbleUv, cobbleDx, cobbleDy);
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuse * ${glsl(COBBLE_COLOUR)} * (0.5 + 0.5 * smoothstep(0.15, 0.6, sett.a)) * (1.0 - (sett.b - 0.78) * 0.9), cobble);
        }`}`);
  }

  private hookRoad(shader: THREE.WebGLProgramParametersWithUniforms, { season, markings, wet }: DetailOptions): void {
    shader.uniforms.uSurfaceSeason = season ?? { value: 0 };
    shader.uniforms.uSurfaceKerb = this.uniforms.concrete;
    shader.uniforms.uSurfaceCobble = this.uniforms.cobble;
    shader.uniforms.uRelief = this.relief;
    shader.uniforms.uReliefWet = wet ?? { value: 0 };
    if (markings) shader.uniforms.uSurfaceMarkings = { value: markings };
    const nominal = NOMINAL_ROUGHNESS.road.toFixed(2);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        uniform float uSurfaceSeason;
        uniform sampler2D uSurfaceKerb, uSurfaceCobble;
        uniform float uReliefWet;${markings ? "\n        uniform sampler2D uSurfaceMarkings;" : ""}${FRAME}${PARALLAX_DECLARATIONS}`)
      // albedo, normal and roughness all read the one displaced coordinate
      .replace("#include <map_fragment>", roadReliefBlock({ markings: !!markings, kerbTiles: KERB_TILES, cobbleTiles: COBBLE_TILES, band: KERB_U }))
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
        vec4 roadDetail = textureGrad(uSurfaceDetail, roadUv, roadDx, roadDy);
        vec4 kerbDetail = vec4(0.5, 0.5, ${nominal}, 1.0);
        // explicit gradients keep the mip level right inside the branch
        if (kerb > 0.0) kerbDetail = textureGrad(uSurfaceKerb, kerbUv, kerbDx, kerbDy);
        float snowed = step(2.5, uSurfaceSeason);
        float detailKeep = (1.0 - roadPaint) * (1.0 - 0.7 * snowed);
        vec4 cobbleDetail = vec4(0.5, 0.5, ${NOMINAL_ROUGHNESS.cobble.toFixed(2)}, 1.0);
        if (cobble > 0.0) cobbleDetail = textureGrad(uSurfaceCobble, cobbleUv, cobbleDx, cobbleDy);
        float grain = mix(mix(roadDetail.b, kerbDetail.b, kerb), cobbleDetail.b, cobble);
        diffuseColor.rgb *= 1.0 + (kerbDetail.b - ${nominal}) * ${PROP_TINT.concrete.toFixed(2)} * kerb * detailKeep;
        roughnessFactor = clamp(mix(roughnessFactor, roughnessFactor * grain / ${nominal}, detailKeep), 0.05, 1.0);`)
      .replace("#include <normal_fragment_maps>", "#include <normal_fragment_maps>"
        + bend("roadDetail", "vMapUv",
          "detailKeep * (1.0 - kerb) * (1.0 - cobble) * (1.0 - smoothstep(12.0, 70.0, length(vViewPosition))) * smoothstep(0.09, 0.7, roughnessFactor)")
        + bend("kerbDetail", "kerbUv",
          "kerb * detailKeep * (1.0 - smoothstep(10.0, 55.0, length(vViewPosition))) * smoothstep(0.09, 0.7, roughnessFactor)")
        + bend("cobbleDetail", "cobbleUv",
          "cobble * detailKeep * (1.0 - smoothstep(14.0, 60.0, length(vViewPosition))) * smoothstep(0.09, 0.7, roughnessFactor)"));
  }

  private hookProp(shader: THREE.WebGLProgramParametersWithUniforms, kind: Exclude<DetailKind, "road">, scale: number): void {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vDetailUv;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        #ifdef USE_INSTANCING
          vec3 sized = position * vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
          // u runs up the sides and along the top, so timber grain follows the post or beam
          vec2 faceUv = abs(normal.x) > 0.5 ? sized.yz : abs(normal.y) > 0.5 ? sized.zx : sized.yx;
        #else
          vec2 faceUv = uv;
        #endif
        vDetailUv = faceUv * ${scale.toFixed(4)};`);
    const nominal = NOMINAL_ROUGHNESS[kind].toFixed(2);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        varying vec2 vDetailUv;${FRAME}`)
      .replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
        vec4 propDetail = texture2D(uSurfaceDetail, vDetailUv);
        roughnessFactor = clamp(roughnessFactor * propDetail.b / ${nominal}, 0.05, 1.0);
        diffuseColor.rgb *= 1.0 + (propDetail.b - ${nominal}) * ${PROP_TINT[kind].toFixed(2)};`)
      .replace("#include <normal_fragment_maps>", "#include <normal_fragment_maps>"
        + bend("propDetail", "vDetailUv", "1.0 - smoothstep(10.0, 55.0, length(vViewPosition))"));
  }

  private queue(): void {
    const tier = this.tier;
    if (tier === 0 || tier === this.builtTier) {
      this.detailWork = null;
      this.detailLeft = 0;
      return;
    }
    this.detailWork = this.buildMaps(tier);
    this.detailLeft = detailSlices(SIZE[tier].road[1]) + (DETAIL_KINDS.length - 1) * detailSlices(SIZE[tier].prop[1]) + detailSlices(SIZE[tier].ground);
  }

  private *buildAlbedo(repaint: ((base: Uint8ClampedArray) => void)[]): Generator<void, void> {
    const base = yield* buildRoadAlbedo(ALBEDO_WIDTH, ALBEDO_HEIGHT);
    for (const paint of repaint) {
      paint(base);
      yield;
    }
  }

  private *buildMaps(tier: 1 | 2): Generator<void, void> {
    const maps = {} as Record<DetailKind, THREE.DataTexture>;
    for (const kind of DETAIL_KINDS) {
      const road = kind === "road";
      const [width, height] = road ? SIZE[tier].road : SIZE[tier].prop;
      const pixels = yield* buildDetail(kind, width, height);
      maps[kind] = data(width, height, pixels, road ? THREE.ClampToEdgeWrapping : THREE.RepeatWrapping, road ? this.anisotropy : Math.min(4, this.anisotropy));
    }
    const size = SIZE[tier].ground;
    const ground = data(size, size, yield* buildGround(size), THREE.RepeatWrapping, Math.min(4, this.anisotropy));
    this.free();
    for (const kind of DETAIL_KINDS) this.uniforms[kind].value = maps[kind];
    this.ground.value = ground;
    this.builtTier = tier;
  }

  private free(): void {
    if (!this.builtTier) return;
    for (const kind of DETAIL_KINDS) {
      this.uniforms[kind].value.dispose();
      this.uniforms[kind].value = this.flat[kind];
    }
    this.ground.value.dispose();
    this.ground.value = this.flatGround;
    this.builtTier = 0;
  }
}

const f = (v: number) => v.toFixed(3);

/** `uSurface`: on, reach of the packed relief (m), ledges on cliffs. */
export const SURFACE_DECLARATIONS = "uniform sampler2D uSurfaceTile; uniform vec3 uSurface; uniform float uRoadWet;";

/**
 * Runs at the end of the ground's colour block, using its distances, derivatives and weights.
 * Leaves `surfaceRough` (negative: keep the material's) and a world-space `surfaceTilt`.
 */
export const SURFACE_BLOCK = `
if (uSurface.x > 0.5) {
  float rockW = stone;
  float grassW = (1.0 - stone) * green * (1.0 - verge * 0.8);
  float soilW = 1.0 - rockW - grassW;
  float moist = clamp(max(lush * 0.55, uRoadWet), 0.0, 1.0) * (1.0 - snow);
  float rough = soilW * mix(${f(ROUGHNESS.soil)}, ${f(ROUGHNESS.dampSoil)}, moist)
    + grassW * mix(${f(ROUGHNESS.grass)}, ${f(ROUGHNESS.dryGrass)}, dry)
    + rockW * ${f(ROUGHNESS.rock)};
  rough = mix(rough, ${f(ROUGHNESS.snow)}, snow) + (fine - 0.5) * 0.14 * (1.0 - snow * 0.6);
  c *= 1.0 - 0.18 * moist * (soilW + grassW * 0.35);
  if (dist < uSurface.y) {
    float fade = 1.0 - smoothstep(uSurface.y * ${f(FADE_FROM)}, uSurface.y, dist);
    vec3 n = normalize(vSlope);
    vec3 tilt = vec3(0.0);
    float grit = 0.0;
    if (rockW < 0.99) {
      vec4 ground = textureGrad(uSurfaceTile, reliefGround.xz / 3.1, gx.xz / 3.1, gy.xz / 3.1);
      vec2 slopeXZ = ground.rg * 2.0 - 1.0;
      tilt = vec3(slopeXZ.x, 0.0, slopeXZ.y) * (soilW * ${f(RELIEF.soil)} + grassW * ${f(RELIEF.grass)});
      tilt *= 1.0 + 0.55 * verge;
      grit = (ground.b - 0.5) * (1.0 - rockW) * (1.0 + 0.45 * verge);
    }
    if (rockW > 0.01) {
      vec3 planes = pow(abs(n), vec3(4.0));
      planes /= max(0.001, planes.x + planes.y + planes.z);
      vec4 top = textureGrad(uSurfaceTile, reliefGround.xz / 5.5, gx.xz / 5.5, gy.xz / 5.5);
      vec2 s = top.rg * 2.0 - 1.0;
      vec3 face = vec3(s.x, 0.0, s.y) * planes.y;
      float pit = top.b * planes.y;
      if (planes.y < 0.95) {
        vec4 alongX = textureGrad(uSurfaceTile, reliefGround.zy / 5.5, gx.zy / 5.5, gy.zy / 5.5);
        vec4 alongZ = textureGrad(uSurfaceTile, reliefGround.xy / 5.5, gx.xy / 5.5, gy.xy / 5.5);
        s = alongX.rg * 2.0 - 1.0;
        face += vec3(0.0, s.y, s.x) * planes.x;
        s = alongZ.rg * 2.0 - 1.0;
        face += vec3(s.x, s.y, 0.0) * planes.z;
        pit += alongX.b * planes.x + alongZ.b * planes.z;
        if (uSurface.z > 0.5) {
          vec2 ledge = vec2(17.0, 4.5);
          s = textureGrad(uSurfaceTile, reliefGround.zy / ledge, gx.zy / ledge, gy.zy / ledge).rg * 2.0 - 1.0;
          face += vec3(0.0, s.y, s.x * 0.3) * planes.x * 0.8;
          s = textureGrad(uSurfaceTile, reliefGround.xy / ledge, gx.xy / ledge, gy.xy / ledge).rg * 2.0 - 1.0;
          face += vec3(s.x * 0.3, s.y, 0.0) * planes.z * 0.8;
        }
      } else {
        pit /= max(0.001, planes.y);
      }
      tilt += face * rockW * ${f(RELIEF.rock)};
      grit += (pit - 0.5) * rockW;
    }
    surfaceTilt = (tilt - n * dot(tilt, n)) * fade * (1.0 - ${f(SNOW_BURIES)} * snow);
    rough += grit * 0.3 * fade * (1.0 - snow * 0.7);
  }
  surfaceRough = clamp(rough, 0.55, 1.0);
}`;

export const SURFACE_ROUGHNESS = "if (surfaceRough >= 0.0) roughnessFactor = surfaceRough;";
export const SURFACE_NORMAL = "normal = normalize(normal + mat3(viewMatrix) * surfaceTilt);";
