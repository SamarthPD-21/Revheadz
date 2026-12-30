import * as THREE from "three";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";
import type { CloudCover } from "../../lib/cruise/forecast";
import { mulberry32 } from "../../lib/cruise/noise";
import type { CloudQuality } from "../../lib/cruise/graphicsQuality";
import { REFLECTION_LAYER } from "./planarReflection";

export type CloudMode = CloudQuality | "off";

/** What lights the clouds, worked out by the atmosphere once per change (linear colours). */
export interface CloudLight {
  /** Towards the sun, or towards the moon once the sun is well down. */
  direction: THREE.Vector3;
  sun: THREE.Color;
  ambient: THREE.Color;
  /** The colour of the air along the horizon, which distant cloud melts into. */
  horizon: THREE.Color;
  /** Strength of the bright rim round clouds in front of the sun. */
  lining: number;
}

const BASE_M = 700;
const TOP_M = 1250;
const SHAPE_SIZE = 48;
const MAP_SIZE = 256;
const BLUE_SIZE = 64;
/** History is dropped when the camera moves further than this in one frame, m. */
const JUMP_M = 60;
/** The share of each new frame in the accumulated picture. */
const NEW_FRAME = 0.12;
const WIND_X = 9;
const WIND_Z = 3.5;
const STEPS: Record<"quarter" | "half", { view: number; light: number; divide: number }> = {
  quarter: { view: 28, light: 3, divide: 4 },
  half: { view: 44, light: 5, divide: 2 },
};

/** Size of the raymarch target for a drawing buffer of this size. */
export function cloudTargetSize(width: number, height: number, mode: "quarter" | "half", out: THREE.Vector2): THREE.Vector2 {
  const { divide } = STEPS[mode];
  return out.set(Math.max(1, Math.floor(width / divide)), Math.max(1, Math.floor(height / divide)));
}

const isVolume = (mode: CloudMode): mode is "quarter" | "half" => mode === "quarter" || mode === "half";

/** Tiling value noise on a lattice of `px` x `py` x `pz` cells over the unit cube. */
function valueNoise(seed: number, px: number, py: number, pz: number): (x: number, y: number, z: number) => number {
  const rand = mulberry32(seed);
  const values = Float32Array.from({ length: px * py * pz }, rand);
  const at = (x: number, y: number, z: number) => values[((z % pz) * py + (y % py)) * px + (x % px)];
  return (x, y, z) => {
    const fx = x * px, fy = y * py, fz = z * pz;
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
    let u = fx - ix, v = fy - iy, w = fz - iz;
    u *= u * (3 - 2 * u);
    v *= v * (3 - 2 * v);
    w *= w * (3 - 2 * w);
    const a = at(ix, iy, iz) * (1 - u) + at(ix + 1, iy, iz) * u;
    const b = at(ix, iy + 1, iz) * (1 - u) + at(ix + 1, iy + 1, iz) * u;
    const c = at(ix, iy, iz + 1) * (1 - u) + at(ix + 1, iy, iz + 1) * u;
    const d = at(ix, iy + 1, iz + 1) * (1 - u) + at(ix + 1, iy + 1, iz + 1) * u;
    return (a * (1 - v) + b * v) * (1 - w) + (c * (1 - v) + d * v) * w;
  };
}

/** Tiling cellular noise, 1 at a cell's feature point and falling away from it: the round billows. */
function worleyNoise(seed: number, cells: number, flat: boolean): (x: number, y: number, z: number) => number {
  const rand = mulberry32(seed);
  const deep = flat ? 1 : cells;
  const points = Float32Array.from({ length: cells * cells * deep * 3 }, rand);
  const wrap = (i: number, n: number) => (i + n) % n;
  return (x, y, z) => {
    const fx = x * cells, fy = y * cells, fz = z * deep;
    const ix = Math.floor(fx), iy = Math.floor(fy), iz = Math.floor(fz);
    let best = 1;
    for (let dz = flat ? 0 : -1; dz <= (flat ? 0 : 1); dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const p = ((wrap(iz + dz, deep) * cells + wrap(iy + dy, cells)) * cells + wrap(ix + dx, cells)) * 3;
          const ox = ix + dx + points[p] - fx;
          const oy = iy + dy + points[p + 1] - fy;
          const oz = flat ? 0 : iz + dz + points[p + 2] - fz;
          best = Math.min(best, ox * ox + oy * oy + oz * oz);
        }
      }
    }
    return 1 - Math.sqrt(best);
  };
}

/** Spreads values evenly over 0..255, so a coverage threshold covers that share of the sky. */
function equalise(values: Float32Array, out: Uint8Array, offset: number, stride: number): void {
  const order = new Uint32Array(values.length);
  for (let i = 0; i < order.length; i++) order[i] = i;
  order.sort((a, b) => values[a] - values[b]);
  for (let rank = 0; rank < order.length; rank++) out[order[rank] * stride + offset] = Math.floor((rank / order.length) * 256);
}

let shapeData: Uint8Array<ArrayBuffer> | null = null;
let mapData: Uint8Array<ArrayBuffer> | null = null;
let blueData: Uint8Array<ArrayBuffer> | null = null;

/** R: the billowed cloud shape; G: the finer noise that wears its edges away. */
function shapeNoise(): Uint8Array<ArrayBuffer> {
  if (shapeData) return shapeData;
  const n = SHAPE_SIZE;
  const value = [valueNoise(11, 4, 4, 4), valueNoise(12, 8, 8, 8), valueNoise(13, 16, 16, 16)];
  const billow = [worleyNoise(14, 4, false), worleyNoise(15, 8, false), worleyNoise(16, 14, false)];
  const shape = new Float32Array(n * n * n);
  const detail = new Float32Array(n * n * n);
  for (let k = 0, i = 0; k < n; k++) {
    for (let j = 0; j < n; j++) {
      for (let x = 0; x < n; x++, i++) {
        const u = x / n, v = j / n, w = k / n;
        const base = value[0](u, v, w) * 0.55 + value[1](u, v, w) * 0.3 + value[2](u, v, w) * 0.15;
        const b1 = billow[1](u, v, w);
        shape[i] = base * 0.6 + billow[0](u, v, w) * 0.28 + b1 * 0.12;
        detail[i] = b1 * 0.55 + billow[2](u, v, w) * 0.45;
      }
    }
  }
  shapeData = new Uint8Array(n * n * n * 2);
  equalise(shape, shapeData, 0, 2);
  equalise(detail, shapeData, 1, 2);
  return shapeData;
}

/** R: heaped cloud seen from below; G: high streaks drawn out along the wind. */
function mapNoise(): Uint8Array<ArrayBuffer> {
  if (mapData) return mapData;
  const n = MAP_SIZE;
  const value = [6, 12, 24, 48, 96].map((p, i) => valueNoise(21 + i, p, p, 1));
  const billow = [worleyNoise(31, 8, true), worleyNoise(32, 20, true)];
  const streak = [valueNoise(41, 3, 22, 1), valueNoise(42, 6, 44, 1), valueNoise(43, 12, 88, 1)];
  const heap = new Float32Array(n * n);
  const high = new Float32Array(n * n);
  for (let y = 0, i = 0; y < n; y++) {
    for (let x = 0; x < n; x++, i++) {
      const u = x / n, v = y / n;
      let sum = 0;
      for (let o = 0, amp = 0.5; o < value.length; o++, amp *= 0.5) sum += amp * value[o](u, v, 0);
      heap[i] = sum * 0.72 + billow[0](u, v, 0) * 0.2 + billow[1](u, v, 0) * 0.08;
      const bend = v + (value[0](u, v, 0) - 0.5) * 0.12;
      const lean = bend - Math.floor(bend);
      high[i] = streak[0](u, lean, 0) * 0.55 + streak[1](u, lean, 0) * 0.3 + streak[2](u, lean, 0) * 0.15;
    }
  }
  mapData = new Uint8Array(n * n * 2);
  equalise(heap, mapData, 0, 2);
  equalise(high, mapData, 1, 2);
  return mapData;
}

/** Noise with its clumps filtered out, so the jitter it drives blurs away cleanly. */
function blueNoise(): Uint8Array<ArrayBuffer> {
  if (blueData) return blueData;
  const n = BLUE_SIZE;
  const rand = mulberry32(51);
  let values = Float32Array.from({ length: n * n }, rand);
  const ranked = new Uint8Array(n * n);
  for (let pass = 0; pass < 4; pass++) {
    const next = new Float32Array(n * n);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        let sum = 0, weight = 0;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const w = Math.exp(-(dx * dx + dy * dy) / 2);
            sum += w * values[((y + dy + n) % n) * n + ((x + dx + n) % n)];
            weight += w;
          }
        }
        next[y * n + x] = values[y * n + x] - sum / weight;
      }
    }
    equalise(next, ranked, 0, 1);
    values = Float32Array.from(ranked, (v) => v / 255);
  }
  blueData = ranked;
  return blueData;
}

function tiled<T extends THREE.DataTexture | THREE.Data3DTexture>(texture: T, filter: THREE.MagnificationTextureFilter = THREE.LinearFilter): T {
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  if (texture instanceof THREE.Data3DTexture) texture.wrapR = THREE.RepeatWrapping;
  texture.magFilter = filter;
  texture.minFilter = filter;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

/** A dome at the far plane: everything solid in the scene is in front of it. */
const DOME_VERTEX = `
  varying vec3 vDir;
  void main() {
    vDir = position;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position.z = gl_Position.w * 0.999999;
  }`;

const COMMON = `
  uniform vec3 uSunDir, uSunColor, uAmbient, uHorizon;
  uniform vec2 uWind, uOrigin;
  uniform float uCoverage, uDensity, uDarkness, uLining;
  vec4 overHorizon(vec3 colour, float alpha, float up) {
    colour = mix(uHorizon, colour, smoothstep(0.015, 0.22, up));
    return vec4(colour, alpha * smoothstep(0.0, 0.07, up));
  }`;

/** Low: the map read once, lit by a flat blend. */
const STATIC_FRAGMENT = `
  ${COMMON}
  uniform sampler2D uMap;
  varying vec3 vDir;
  void main() {
    vec3 d = normalize(vDir);
    if (d.y <= 0.0) discard;
    vec2 uv = d.xz / (d.y + 0.14) * 0.2 + uWind / 6000.0;
    vec2 n = texture2D(uMap, uv).rg;
    float edge = 1.0 - uCoverage;
    float heap = smoothstep(edge - 0.06, edge + 0.22, n.r);
    float streak = smoothstep(0.66, 1.0, n.g) * 0.3 * (1.0 - uDarkness);
    float core = smoothstep(edge, edge + 0.5, n.r);
    float sunward = pow(max(dot(d, uSunDir), 0.0), 6.0);
    vec3 colour = uAmbient * 1.1 + uSunColor * (0.85 - 0.45 * core + uLining * sunward * (1.0 - core));
    colour *= 1.0 - uDarkness * 0.6;
    float alpha = max(heap * mix(0.75, 1.0, uDensity), streak);
    gl_FragColor = overHorizon(mix(uSunColor + uAmbient * 0.4, colour, heap), alpha, d.y);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

/** Medium: a heaped layer in two heights with a shadow read towards the sun, and high streaks. */
const LAYERED_FRAGMENT = `
  ${COMMON}
  uniform sampler2D uMap;
  varying vec3 vDir;
  float heapAt(vec2 p) {
    return texture2D(uMap, p / 5200.0).r * 0.78 + texture2D(uMap, p / 1700.0 + 0.37).r * 0.22;
  }
  void main() {
    vec3 d = normalize(vDir);
    if (d.y <= 0.0) discard;
    vec2 ray = d.xz / (d.y + 0.07);
    vec2 base = uOrigin + uWind + ray * ${BASE_M.toFixed(1)};
    vec2 top = uOrigin + uWind * 1.15 + ray * ${(BASE_M + 180).toFixed(1)};
    float n = heapAt(base);
    float m = heapAt(top);
    float edge = 1.0 - uCoverage * 0.92 - smoothstep(0.86, 1.0, uCoverage) * 0.12;
    float low = smoothstep(edge, edge + 0.2, n);
    float high = smoothstep(edge + 0.08, edge + 0.3, m);
    float body = max(low, high * 0.85);
    vec2 toSun = uSunDir.xz / (abs(uSunDir.y) + 0.35);
    float shade = heapAt(base + toSun * 220.0);
    float lit = clamp(0.75 + (n - shade) * 2.6, 0.15, 1.15);
    float core = smoothstep(0.02, 0.45, n - edge);
    float sunward = pow(max(dot(d, uSunDir), 0.0), 7.0);
    vec3 colour = uAmbient * (0.75 + 0.45 * high) + uSunColor * (lit * (1.0 - core * 0.35) + uLining * sunward * (1.0 - core) * 1.3);
    colour *= 1.0 - uDarkness * (0.45 + 0.25 * core);
    float streak = smoothstep(0.62, 1.0, texture2D(uMap, (uOrigin + uWind * 2.0 + ray * 2600.0) / 14000.0).g) * 0.4 * (1.0 - uDarkness);
    float a = body * mix(0.8, 0.98, uDensity);
    float alpha = a + streak * (1.0 - a);
    colour = (colour * a + (uSunColor + uAmbient * 0.35) * streak * (1.0 - a)) / max(alpha, 1e-4);
    gl_FragColor = overHorizon(colour, alpha, d.y);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

const MARCH_VERTEX = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }`;

/** High and Ultra: the slab marched at low resolution and blended with what was seen last frame. */
const MARCH_FRAGMENT = `
  precision highp sampler3D;
  ${COMMON}
  uniform sampler3D uShape;
  uniform sampler2D uMap, uBlue, uHistory;
  uniform mat4 uProjectionInverse, uCameraWorld, uPreviousViewProjection;
  uniform vec3 uCamera;
  uniform float uFrame, uBlend;
  #ifdef CAPTURE
    varying vec3 vDir;
  #else
    varying vec2 vUv;
  #endif

  float densityAt(vec3 p, bool detailed) {
    float h = (p.y - ${BASE_M.toFixed(1)}) / ${(TOP_M - BASE_M).toFixed(1)};
    if (h <= 0.0 || h >= 1.0) return 0.0;
    vec2 flow = p.xz + uWind;
    float patchy = textureLod(uMap, flow / 23000.0, 0.0).r - 0.5;
    float cover = clamp(uCoverage + (patchy * 0.3 - 0.2) * (1.0 - uCoverage), 0.0, 1.0);
    float profile = smoothstep(0.0, 0.12, h) * (1.0 - smoothstep(0.35 + 0.45 * uCoverage, 1.0, h));
    float shape = textureLod(uShape, vec3(flow.x, p.y * 1.6, flow.y) / 3100.0, 0.0).r;
    float d = clamp((shape * mix(0.65, 1.0, profile) - (1.0 - cover)) / 0.3 + smoothstep(0.86, 1.0, cover) * 0.25, 0.0, 1.0) * profile;
    if (d <= 0.0 || !detailed) return d;
    float wear = textureLod(uShape, vec3(flow.x + uWind.x * 0.4, p.y * 1.3, flow.y) / 720.0, 0.0).g;
    float erosion = (1.0 - wear) * 0.42 * (1.0 - d * 0.6);
    return clamp((d - erosion) / (1.0 - erosion), 0.0, 1.0);
  }

  void main() {
    #ifdef CAPTURE
    vec3 dir = normalize(vDir);
    #else
    vec4 far = uProjectionInverse * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
    vec3 dir = normalize(mat3(uCameraWorld) * (far.xyz / far.w));
    #endif
    vec4 result = vec4(0.0);
    float seen = 9000.0;
    if (dir.y > 0.004) {
      float enter = max((${BASE_M.toFixed(1)} - uCamera.y) / dir.y, 0.0);
      float leave = min(max((${TOP_M.toFixed(1)} - uCamera.y) / dir.y, 0.0), enter + 4200.0);
      if (enter < 16000.0) {
        #ifdef CAPTURE
        float jitter = 0.5;
        #else
        float jitter = fract(texture2D(uBlue, gl_FragCoord.xy / ${BLUE_SIZE.toFixed(1)}).r + uFrame * 0.6180339887);
        #endif
        float stride = (leave - enter) / float(VIEW_STEPS);
        float t = enter + stride * jitter;
        float through = 1.0;
        vec3 light = vec3(0.0);
        float facing = max(dot(dir, uSunDir), 0.0);
        float rim = pow(facing, 12.0) * uLining;
        float extinction = mix(0.014, 0.05, uDensity);
        float weighted = 0.0;
        for (int i = 0; i < VIEW_STEPS; i++) {
          vec3 p = uCamera + dir * t;
          float d = densityAt(p, true);
          if (d > 0.001) {
            float depth = 0.0;
            float reach = 35.0;
            vec3 q = p;
            for (int j = 0; j < LIGHT_STEPS; j++) {
              q += uSunDir * reach;
              depth += densityAt(q, false) * reach;
              reach *= 1.6;
            }
            float tau = depth * extinction * 0.6;
            float beer = max(exp(-tau), exp(-tau * 0.25) * 0.45);
            float powder = 1.0 - exp(-(d * 3.0 + tau * 2.0));
            float scatter = beer * mix(powder * 1.35, 1.0, facing * 0.7 + 0.15);
            float h = clamp((p.y - ${BASE_M.toFixed(1)}) / ${(TOP_M - BASE_M).toFixed(1)}, 0.0, 1.0);
            vec3 source = uSunColor * (scatter * (1.15 + 0.5 * facing * facing) + rim * beer * 2.4)
              + uAmbient * mix(0.65, 1.35, h);
            source *= 1.0 - uDarkness * mix(0.7, 0.35, h);
            float kept = exp(-d * extinction * stride);
            float added = through * (1.0 - kept);
            light += source * added;
            weighted += t * added;
            through *= kept;
            if (through < 0.02) break;
          }
          t += stride;
        }
        float alpha = clamp((1.0 - through) / 0.98, 0.0, 1.0);
        if (alpha > 0.001) {
          seen = weighted / max(1.0 - through, 1e-4);
          // broad darker and paler swells, so a full overcast is not one flat sheet
          float swell = textureLod(uMap, (uCamera.xz + dir.xz * seen + uWind) / 6500.0, 0.0).r;
          vec3 colour = light / max(1.0 - through, 1e-4) * mix(1.0, 0.6 + 0.8 * swell, uDarkness);
          vec4 faded = overHorizon(colour, alpha, dir.y);
          faded.rgb = mix(uHorizon, faded.rgb, exp(-seen / 14000.0));
          faded.a *= 1.0 - smoothstep(9000.0, 16000.0, enter);
          result = vec4(faded.rgb * faded.a, faded.a);
        }
      }
      float streak = smoothstep(0.62, 1.0, texture2D(uMap, (uOrigin + uWind * 2.0 + dir.xz / (dir.y + 0.07) * 2600.0) / 14000.0).g)
        * 0.36 * (1.0 - uDarkness) * smoothstep(0.02, 0.15, dir.y);
      result += vec4((uSunColor + uAmbient * 0.35) * streak, streak) * (1.0 - result.a);
    }
    #ifdef CAPTURE
    gl_FragColor = vec4(result.rgb / max(result.a, 0.0001), result.a);
    #else
    vec4 before = uPreviousViewProjection * vec4(uCamera + dir * seen, 1.0);
    if (uBlend < 1.0 && before.w > 0.0) {
      vec2 last = before.xy / before.w * 0.5 + 0.5;
      if (all(greaterThanEqual(last, vec2(0.0))) && all(lessThanEqual(last, vec2(1.0))))
        result = mix(texture2D(uHistory, last), result, uBlend);
    }
    gl_FragColor = result;
    #endif
  }`;

const COMPOSITE_FRAGMENT = `
  uniform sampler2D uClouds;
  uniform vec2 uViewport;
  varying vec3 vDir;
  void main() {
    vec4 cloud = texture2D(uClouds, gl_FragCoord.xy / uViewport);
    if (cloud.a < 0.002) discard;
    gl_FragColor = vec4(cloud.rgb / cloud.a, cloud.a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

function skyUniforms() {
  return {
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Color(1, 1, 1) },
    uAmbient: { value: new THREE.Color(0.4, 0.5, 0.7) },
    uHorizon: { value: new THREE.Color(0.6, 0.7, 0.85) },
    uWind: { value: new THREE.Vector2() },
    uOrigin: { value: new THREE.Vector2() },
    uCoverage: { value: 0.36 },
    uDensity: { value: 0.5 },
    uDarkness: { value: 0 },
    uLining: { value: 0.4 },
  };
}

interface Volume {
  shape: THREE.Data3DTexture;
  blue: THREE.DataTexture;
  material: THREE.ShaderMaterial;
  quad: FullScreenQuad;
  targets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
}

/**
 * The cloud layer in the sky. One mesh in the scene whatever the quality: a map read once (Low),
 * a lit flat layer (Medium), or the picture of a raymarched slab (High and Ultra), which a second,
 * cheaper mesh stands in for where the sky is mirrored.
 */
export class CloudLayer {
  readonly group = new THREE.Group();
  private readonly uniforms = skyUniforms();
  private readonly dome = new THREE.SphereGeometry(4100, 32, 12, 0, Math.PI * 2, 0, Math.PI * 0.52);
  private readonly map: THREE.DataTexture;
  private sky: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private mirror: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> | null = null;
  private volume: Volume | null = null;
  private current: CloudMode = "off";
  private floatTargets: boolean | null = null;
  private frame = 0;
  private history = false;
  private readonly size = new THREE.Vector2();
  private readonly buffer = new THREE.Vector2();
  private readonly eye = new THREE.Vector3();
  private readonly lastEye = new THREE.Vector3();
  private readonly viewProjection = new THREE.Matrix4();

  constructor(private readonly renderer: THREE.WebGLRenderer, mode: CloudMode = "layered") {
    this.map = tiled(new THREE.DataTexture(mapNoise(), MAP_SIZE, MAP_SIZE, THREE.RGFormat));
    this.setMode(mode);
  }

  private capture?: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;

  /** `light` is that of the hour being captured, which may be ahead of the live sky. */
  freezeCapture(scene: THREE.Scene, direction: THREE.Vector3, cover: CloudCover, light?: CloudLight): void {
    if (this.current === "off") return;
    if (!this.capture) {
      const march = this.current === "half" && this.volume;
      const material = this.flatMaterial(march ? MARCH_FRAGMENT : this.current === "dome" ? STATIC_FRAGMENT : LAYERED_FRAGMENT);
      Object.assign(material.uniforms, skyUniforms());
      material.depthTest = false;
      material.toneMapped = false;
      if (march) {
        material.defines = { CAPTURE: 1, VIEW_STEPS: 10, LIGHT_STEPS: 2 };
        material.uniforms.uShape = march.material.uniforms.uShape;
        material.uniforms.uCamera = { value: new THREE.Vector3() };
      }
      this.capture = new THREE.Mesh(this.dome, material);
      this.capture.renderOrder = 2;
      this.capture.frustumCulled = false;
      scene.add(this.capture);
    }
    const u = this.capture.material.uniforms;
    for (const [name, uniform] of Object.entries(this.uniforms)) {
      if (typeof uniform.value === "number") u[name].value = uniform.value;
      else u[name].value.copy(uniform.value);
    }
    u.uSunDir.value.copy(direction);
    if (light) {
      u.uSunColor.value.copy(light.sun);
      u.uAmbient.value.copy(light.ambient);
      u.uHorizon.value.copy(light.horizon);
      u.uLining.value = light.lining;
    }
    u.uCoverage.value = cover.coverage;
    u.uDensity.value = cover.density;
    u.uDarkness.value = cover.darkness;
    u.uCamera?.value.set(u.uOrigin.value.x, this.eye.y, u.uOrigin.value.y);
  }

  get mode(): CloudMode {
    return this.current;
  }

  /** The raymarch's targets, while there is one. */
  get targets(): readonly THREE.WebGLRenderTarget[] {
    return this.volume?.targets ?? [];
  }

  setMode(requested: CloudMode): void {
    let mode = requested;
    if (isVolume(mode)) {
      this.floatTargets ??= Boolean((this.renderer.getContext() as WebGL2RenderingContext).getExtension("EXT_color_buffer_float"));
      if (!this.floatTargets) mode = "layered";
    }
    if (mode === this.current) return;
    this.release();
    this.current = mode;
    if (mode === "off") return;
    if (!isVolume(mode)) {
      this.sky = this.mesh(this.flatMaterial(mode === "dome" ? STATIC_FRAGMENT : LAYERED_FRAGMENT));
      this.sky.layers.enable(REFLECTION_LAYER);
      return;
    }
    this.volume = this.makeVolume(mode);
    this.sky = this.mesh(new THREE.ShaderMaterial({
      name: "CloudComposite",
      vertexShader: DOME_VERTEX,
      fragmentShader: COMPOSITE_FRAGMENT,
      uniforms: { uClouds: { value: this.volume.targets[0].texture }, uViewport: { value: new THREE.Vector2(1, 1) } },
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      fog: false,
    }));
    this.mirror = this.mesh(this.flatMaterial(LAYERED_FRAGMENT));
    this.mirror.layers.set(REFLECTION_LAYER);
  }

  setLight(light: CloudLight, cover: CloudCover): void {
    const u = this.uniforms;
    u.uSunDir.value.copy(light.direction);
    u.uSunColor.value.copy(light.sun);
    u.uAmbient.value.copy(light.ambient);
    u.uHorizon.value.copy(light.horizon);
    u.uLining.value = light.lining;
    u.uCoverage.value = cover.coverage;
    u.uDensity.value = cover.density;
    u.uDarkness.value = cover.darkness;
  }

  /** Moves the clouds on the wind, and keeps their place in the world as the sky follows the camera. */
  follow(camera: THREE.Vector3, time: number): void {
    this.uniforms.uWind.value.set(time * WIND_X, time * WIND_Z);
    this.uniforms.uOrigin.value.set(camera.x, camera.z);
  }

  /** Marches this frame's picture, ahead of the draw that shows it. Does nothing below High. */
  render(camera: THREE.PerspectiveCamera): void {
    const volume = this.volume;
    const sky = this.sky;
    if (!volume || !sky || !isVolume(this.current)) return;
    const renderer = this.renderer;
    const { x, y } = renderer.getDrawingBufferSize(this.buffer);
    const size = cloudTargetSize(x, y, this.current, this.size);
    const [into, last] = volume.targets;
    if (into.width !== size.x || into.height !== size.y) {
      into.setSize(size.x, size.y);
      last.setSize(size.x, size.y);
      this.history = false;
    }
    camera.updateMatrixWorld();
    this.eye.setFromMatrixPosition(camera.matrixWorld);
    if (this.eye.distanceToSquared(this.lastEye) > JUMP_M * JUMP_M) this.history = false;
    const u = volume.material.uniforms;
    u.uProjectionInverse.value.copy(camera.projectionMatrixInverse);
    u.uCameraWorld.value.copy(camera.matrixWorld);
    u.uPreviousViewProjection.value.copy(this.viewProjection);
    u.uCamera.value.copy(this.eye);
    u.uHistory.value = last.texture;
    u.uBlend.value = this.history ? NEW_FRAME : 1;
    u.uFrame.value = this.frame = (this.frame + 1) % 64;

    const previous = renderer.getRenderTarget();
    renderer.setRenderTarget(into);
    volume.quad.render(renderer);
    renderer.setRenderTarget(previous);

    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.lastEye.copy(this.eye);
    this.history = true;
    sky.material.uniforms.uClouds.value = into.texture;
    sky.material.uniforms.uViewport.value.set(x, y);
    volume.targets[0] = last;
    volume.targets[1] = into;
  }

  dispose(): void {
    this.release();
    this.current = "off";
    this.dome.dispose();
    this.map.dispose();
  }

  private mesh(material: THREE.ShaderMaterial): THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> {
    const mesh = new THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>(this.dome, material);
    mesh.name = "clouds";
    mesh.renderOrder = -0.25;
    mesh.frustumCulled = false;
    this.group.add(mesh);
    return mesh;
  }

  private flatMaterial(fragmentShader: string): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      name: "Clouds",
      vertexShader: DOME_VERTEX,
      fragmentShader,
      uniforms: { ...this.uniforms, uMap: { value: this.map } },
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
      fog: false,
    });
  }

  private makeVolume(mode: "quarter" | "half"): Volume {
    const shape = tiled(new THREE.Data3DTexture(shapeNoise(), SHAPE_SIZE, SHAPE_SIZE, SHAPE_SIZE));
    shape.format = THREE.RGFormat;
    const blue = tiled(new THREE.DataTexture(blueNoise(), BLUE_SIZE, BLUE_SIZE, THREE.RedFormat), THREE.NearestFilter);
    const material = new THREE.ShaderMaterial({
      name: "CloudMarch",
      vertexShader: MARCH_VERTEX,
      fragmentShader: MARCH_FRAGMENT,
      defines: { VIEW_STEPS: STEPS[mode].view, LIGHT_STEPS: STEPS[mode].light },
      uniforms: {
        ...this.uniforms,
        uShape: { value: shape },
        uMap: { value: this.map },
        uBlue: { value: blue },
        uHistory: { value: null },
        uProjectionInverse: { value: new THREE.Matrix4() },
        uCameraWorld: { value: new THREE.Matrix4() },
        uPreviousViewProjection: { value: new THREE.Matrix4() },
        uCamera: { value: new THREE.Vector3() },
        uFrame: { value: 0 },
        uBlend: { value: 1 },
      },
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    const target = () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, stencilBuffer: false });
    this.history = false;
    return { shape, blue, material, quad: new FullScreenQuad(material), targets: [target(), target()] };
  }

  /** Frees everything the current mode owns; the map and the dome stay for the next. */
  private release(): void {
    this.capture?.removeFromParent();
    this.capture?.material.dispose();
    this.capture = undefined;
    for (const mesh of [this.sky, this.mirror]) {
      if (!mesh) continue;
      this.group.remove(mesh);
      mesh.material.dispose();
    }
    this.sky = this.mirror = null;
    const volume = this.volume;
    if (!volume) return;
    this.volume = null;
    volume.shape.dispose();
    volume.blue.dispose();
    volume.material.dispose();
    volume.targets.forEach((target) => target.dispose());
  }
}
