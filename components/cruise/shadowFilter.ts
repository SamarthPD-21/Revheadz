import * as THREE from "three";
import { SHADOW_VOLUMES, shadowTexel, type ShadowLevel } from "../../lib/cruise/shadows";

export interface ShadowFilterConfig {
  level: ShadowLevel;
  /** Filtered taps: 4, 8 or 12. */
  samples: number;
  /** Filter radius in shadow-map texels close to the camera, far from it, and at most. */
  nearRadius: number;
  farRadius: number;
  maxRadius: number;
  /** 0 disables blocker search. */
  blockerSamples: number;
  enabled: boolean;
}

export const SHADOW_FILTERS = {
  off: { level: "off", samples: 0, nearRadius: 0, farRadius: 0, maxRadius: 0, blockerSamples: 0, enabled: false },
  on: { level: "on", samples: 4, nearRadius: 0.8, farRadius: 1.8, maxRadius: 2, blockerSamples: 0, enabled: true },
  sharpOn: { level: "on", samples: 8, nearRadius: 0.8, farRadius: 2.2, maxRadius: 2.5, blockerSamples: 0, enabled: true },
  high: { level: "high", samples: 8, nearRadius: 0.9, farRadius: 2.6, maxRadius: 3, blockerSamples: 0, enabled: true },
  ultra: { level: "high", samples: 12, nearRadius: 0.9, farRadius: 2.6, maxRadius: 5, blockerSamples: 4, enabled: true },
} as const satisfies Record<string, ShadowFilterConfig>;

/** Penumbra width per metre between a blocker and the surface it shades. */
const SUN_SPREAD = 0.015;
const PCF_START = "#if defined( SHADOWMAP_TYPE_PCF )";
const PCF_END = "#elif defined( SHADOWMAP_TYPE_PCF_SOFT )";

const float = (n: number) => n.toFixed(6);

/** One line per tap, spread evenly over the unit disc. */
function disc(count: number, line: (x: string, y: string) => string): string {
  return Array.from({ length: count }, (_, i) => {
    const r = Math.sqrt((i + 0.5) / count), a = i * 2.3999632;
    return line(float(r * Math.cos(a)), float(r * Math.sin(a)));
  }).join("\n");
}

/**
 * Three's shadow chunk with its PCF branch swapped for this filter. The comparison and the bias stay
 * Three's own. Returns the chunk untouched if its shape is not the expected one.
 */
export function shadowChunk(config: ShadowFilterConfig, source: string = THREE.ShaderChunk.shadowmap_pars_fragment): string {
  // the point-light code further down also tests for PCF; the first occurrence is the sun's
  const start = source.indexOf(PCF_START);
  const end = source.indexOf(PCF_END);
  const at = source.indexOf("float getShadow(");
  if (!config.enabled || at < 0 || start < at || end < start) return source;
  const volume = SHADOW_VOLUMES[config.level];
  // each tap blends four comparisons, so small kernels stay smooth
  const helper = `float sfCompare( sampler2D map, vec2 size, vec2 uv, float compare ) {
    vec2 t = 1.0 / size;
    vec2 p = uv * size - 0.5;
    vec2 f = fract( p );
    vec2 base = ( floor( p ) + 0.5 ) * t;
    return mix(
      mix( texture2DCompare( map, base, compare ), texture2DCompare( map, base + vec2( t.x, 0.0 ), compare ), f.x ),
      mix( texture2DCompare( map, base + vec2( 0.0, t.y ), compare ), texture2DCompare( map, base + t, compare ), f.x ),
      f.y );
  }
  `;
  const blockers = config.blockerSamples === 0 ? "" : `
    float sfSum = 0.0;
    float sfCount = 0.0;
    float sfDepth;
${disc(config.blockerSamples, (x, y) => `    sfDepth = unpackRGBAToDepth( texture2D( shadowMap, shadowCoord.xy + vec2( ${x}, ${y} ) * texelSize * ${float(config.maxRadius)} ) );
    if ( sfDepth < shadowCoord.z ) { sfSum += sfDepth; sfCount += 1.0; }`)}
    if ( sfCount > 0.0 ) {
      float sfGap = ( shadowCoord.z - sfSum / sfCount ) * ${float(volume.far - volume.near)};
      sfRadius = clamp( ${float(config.nearRadius)} + sfGap * ${float(SUN_SPREAD / shadowTexel(config.level))}, ${float(config.nearRadius)}, ${float(config.maxRadius)} );
    }`;
  // gl_FragCoord.w is one over the view depth
  const body = `${PCF_START}
    vec2 texelSize = vec2( 1.0 ) / shadowMapSize;
    float sfRadius = mix( ${float(config.nearRadius)}, ${float(config.farRadius)}, smoothstep( 6.0, 60.0, 1.0 / gl_FragCoord.w ) );${blockers}
    vec2 sfStep = texelSize * sfRadius;
    shadow = 0.0;
${disc(config.samples, (x, y) => `    shadow += sfCompare( shadowMap, shadowMapSize, shadowCoord.xy + vec2( ${x}, ${y} ) * sfStep, shadowCoord.z );`)}
    shadow *= ${float(1 / config.samples)};
  `;
  return source.slice(0, at) + helper + source.slice(at, start) + body + source.slice(end);
}

type Filtered = THREE.Material & { userData: { shadowFilter?: ShadowFilterConfig } };

/**
 * Gives one receiving material this filter, leaving the shared shader chunks alone. Returns true
 * when the material's program has to be rebuilt.
 */
export function applyShadowFilter(material: THREE.Material, config: ShadowFilterConfig): boolean {
  const target = material as Filtered;
  const current = target.userData.shadowFilter;
  if (current === config || (!current && !config.enabled)) return false;
  target.userData.shadowFilter = config;
  if (current) return true;
  const compile = material.onBeforeCompile;
  const key = material.customProgramCacheKey;
  // the default key is the compile hook's source, which would be the same for every wrapped material
  const source = key === THREE.Material.prototype.customProgramCacheKey ? compile.toString() : null;
  material.onBeforeCompile = (shader, renderer) => {
    compile.call(material, shader, renderer);
    const active = target.userData.shadowFilter;
    if (active?.enabled) shader.fragmentShader = shader.fragmentShader.replace("#include <shadowmap_pars_fragment>", () => shadowChunk(active));
  };
  material.customProgramCacheKey = () => {
    const active = target.userData.shadowFilter;
    return `${source ?? key.call(material)}|shadow:${active?.level}:${active?.samples}:${active?.maxRadius}:${active?.blockerSamples}`;
  };
  return true;
}

export function shadowFilterForTier(tier: string | undefined, shadows: ShadowLevel | undefined): ShadowFilterConfig {
  if (shadows === "off") return SHADOW_FILTERS.off;
  if (shadows === "high") return tier === "ultra" ? SHADOW_FILTERS.ultra : SHADOW_FILTERS.high;
  return tier === "high" ? SHADOW_FILTERS.sharpOn : SHADOW_FILTERS.on;
}
