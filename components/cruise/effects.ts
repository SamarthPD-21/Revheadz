import { uploadSpan } from "../../lib/cruise/uploadRange";
import * as THREE from "three";
import { emitAdditive, preserveSignal } from "./emissiveBloom";
import type { Tier } from "../../lib/cruise/graphicsQuality";
import { SURFACE_TIERS } from "../../lib/cruise/surfaceContact";
import { emptyBounds, includePoint, type Bounds3 } from "../../lib/cruise/visibility";

/**
 * Skid marks: dark rubber left on the road where a tyre slides or spins, and ruts or light
 * tracks torn into loose ground. Each tyre lays a ribbon of quads behind it while it is
 * marking; they are kept in one ring of segments, each with its creation time and lifetime so
 * the shader fades old tracks out.
 */
export class SkidMarks {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly max: number;
  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private readonly track: Float32Array;
  private readonly timeUniform = { value: 0 };
  private next = 0;
  private filled = 0;
  private time = 0;
  private lifeScale = SURFACE_TIERS.medium.trackLife;
  private widthScale = SURFACE_TIERS.medium.trackWidth;
  private step = SURFACE_TIERS.medium.trackStep;
  private readonly lastL = new Float32Array(8 * 3);
  private readonly lastR = new Float32Array(8 * 3);
  private readonly lastA = new Float32Array(8);
  private readonly active = new Uint8Array(8);
  private readonly bounds: Bounds3 = emptyBounds();
  private readonly sphere = new THREE.Sphere();

  constructor(segments = 3000) {
    this.max = segments;
    this.pos = new Float32Array(segments * 4 * 3);
    this.col = new Float32Array(segments * 4 * 4);
    this.track = new Float32Array(segments * 4 * 4);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("color", new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("aTrack", new THREE.BufferAttribute(this.track, 4).setUsage(THREE.DynamicDrawUsage));
    const idx = new Uint32Array(segments * 6);
    for (let i = 0; i < segments; i++) {
      const a = i * 4;
      const k = i * 6;
      idx[k] = a; idx[k + 1] = a + 1; idx[k + 2] = a + 2;
      idx[k + 3] = a; idx[k + 4] = a + 2; idx[k + 5] = a + 3;
    }
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.setDrawRange(0, 0);
    const material = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uTime = this.timeUniform;
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute vec4 aTrack;\nvarying vec4 vTrack;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvTrack = aTrack;");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform float uTime;\nvarying vec4 vTrack;")
        .replace("#include <color_fragment>", "#include <color_fragment>\nfloat trackAge = uTime - vTrack.x;\ndiffuseColor.a *= 1.0 - smoothstep(vTrack.y * 0.55, vTrack.y, trackAge);");
    };
    material.customProgramCacheKey = () => "cruise-skid-track-fade";
    this.mesh = new THREE.Mesh(g, material);
    this.mesh.frustumCulled = true;
    this.mesh.visible = false;
    this.mesh.renderOrder = 1;
  }

  /** Shader clock and birth time for newly laid tracks, s. */
  setTime(time: number): void {
    this.time = time;
    this.timeUniform.value = time;
  }

  /** Tier scaling for track lifetime, segment spacing and width. */
  setTier(tier: Tier): void {
    const { trackLife, trackStep, trackWidth } = SURFACE_TIERS[tier];
    this.lifeScale = trackLife;
    this.step = trackStep;
    this.widthScale = trackWidth;
  }

  /** Lifts one tyre's ribbon so the next mark starts a fresh strip. */
  lift(tyre: number): void {
    if (tyre >= 0 && tyre < 8) this.active[tyre] = 0;
  }

  /** Drops every mark and breaks every ribbon, for a reset, restore or teleport. */
  clear(): void {
    this.next = 0;
    this.filled = 0;
    this.active.fill(0);
    emptyBounds(this.bounds);
    this.mesh.geometry.setDrawRange(0, 0);
    this.mesh.visible = false;
  }

  /**
   * A tyre at `at` (on the ground), heading along `fwd`, `width` wide, marking this hard (0-1;
   * 0 lifts the ribbon). `ground` is the colour of what it marks. `surfaceId` and `life` feed
   * the fade shader; `rut` (0-1) is stored with the segment as well.
   */
  lay(tyre: number, at: THREE.Vector3, fwd: THREE.Vector3, width: number, amount: number, ground: THREE.Color, surfaceId = 0, life = 14, rut = 1): void {
    if (tyre < 0 || tyre >= 8) return;
    if (amount < 0.05) {
      this.active[tyre] = 0;
      return;
    }
    const half = width * this.widthScale * 0.5;
    const sx = -fwd.z * half;
    const sz = fwd.x * half;
    const lx = at.x + sx, ly = at.y + 0.02, lz = at.z + sz;
    const rx = at.x - sx, rz = at.z - sz;
    const a = Math.min(0.75, amount * rut * 0.85);
    const o = tyre * 3;
    const L = this.lastL, R = this.lastR;
    if (!this.active[tyre]) {
      this.active[tyre] = 1;
      L[o] = lx; L[o + 1] = ly; L[o + 2] = lz;
      R[o] = rx; R[o + 1] = ly; R[o + 2] = rz;
      this.lastA[tyre] = a;
      return;
    }
    const dx = L[o] - lx, dz = L[o + 2] - lz;
    const dist = dx * dx + dz * dz;
    if (dist < this.step * this.step) return;
    if (dist > 144) {
      // a teleport or reset: start a new strip instead of stretching a quad across the world
      L[o] = lx; L[o + 1] = ly; L[o + 2] = lz;
      R[o] = rx; R[o + 1] = ly; R[o + 2] = rz;
      this.lastA[tyre] = a;
      return;
    }
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    const p = this.pos;
    const c = this.col;
    const t = this.track;
    const prevA = this.lastA[tyre];
    let k = i * 12;
    p[k] = L[o]; p[k + 1] = L[o + 1]; p[k + 2] = L[o + 2];
    includePoint(this.bounds, p[k], p[k + 1], p[k + 2]);
    k += 3;
    p[k] = R[o]; p[k + 1] = R[o + 1]; p[k + 2] = R[o + 2];
    includePoint(this.bounds, p[k], p[k + 1], p[k + 2]);
    k += 3;
    p[k] = rx; p[k + 1] = ly; p[k + 2] = rz;
    includePoint(this.bounds, p[k], p[k + 1], p[k + 2]);
    k += 3;
    p[k] = lx; p[k + 1] = ly; p[k + 2] = lz;
    includePoint(this.bounds, p[k], p[k + 1], p[k + 2]);
    const r = ground.r, g = ground.g, b = ground.b;
    k = i * 16;
    c[k] = r; c[k + 1] = g; c[k + 2] = b; c[k + 3] = prevA;
    c[k + 4] = r; c[k + 5] = g; c[k + 6] = b; c[k + 7] = prevA;
    c[k + 8] = r; c[k + 9] = g; c[k + 10] = b; c[k + 11] = a;
    c[k + 12] = r; c[k + 13] = g; c[k + 14] = b; c[k + 15] = a;
    const lifeS = (life * this.lifeScale);
    k = i * 16;
    for (let v = 0; v < 4; v++) {
      const j = k + v * 4;
      t[j] = this.time; t[j + 1] = lifeS; t[j + 2] = surfaceId; t[j + 3] = rut;
    }
    L[o] = lx; L[o + 1] = ly; L[o + 2] = lz;
    R[o] = rx; R[o + 1] = ly; R[o + 2] = rz;
    this.lastA[tyre] = a;
    const geo = this.mesh.geometry;
    this.filled = Math.min(this.max, this.filled + 1);
    geo.setDrawRange(0, this.filled * 6);
    uploadSpan(geo.attributes.position as THREE.BufferAttribute, i * 4, i * 4 + 4);
    uploadSpan(geo.attributes.color as THREE.BufferAttribute, i * 4, i * 4 + 4);
    uploadSpan(geo.attributes.aTrack as THREE.BufferAttribute, i * 4, i * 4 + 4);
    this.mesh.visible = true;
    this.mesh.frustumCulled = true;
    const sb = this.bounds;
    this.sphere.center.set((sb.minX + sb.maxX) * 0.5, (sb.minY + sb.maxY) * 0.5, (sb.minZ + sb.maxZ) * 0.5);
    this.sphere.radius = Math.hypot(sb.maxX - this.sphere.center.x, sb.maxY - this.sphere.center.y, sb.maxZ - this.sphere.center.z) + 0.1;
    geo.boundingSphere = this.sphere;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

/** The centre, outward axis and inner radius of a pipe in car space. */
export interface ExhaustOutlet {
  position: THREE.Vector3;
  direction: THREE.Vector3;
  radius: number;
}

export interface FlamePop {
  heat: number;
  decay: number;
  size: number;
  seed: number;
  wobble: number;
  curl: number;
}

export function flamePop(kind: "bang" | "pop" | "crack", rand: () => number): FlamePop {
  const base = kind === "bang" ? [1, 10, 0.84] : kind === "crack" ? [0.82, 15, 0.59] : [0.58, 20, 0.4];
  const jitter = 0.85 + 0.3 * rand();
  return {
    heat: base[0] * (0.92 + 0.16 * rand()),
    decay: base[1] * (0.82 + 0.36 * rand()),
    size: base[2] * jitter,
    seed: rand() * 97.13,
    wobble: 0.7 + 0.7 * rand(),
    curl: (rand() - 0.5) * 1.4,
  };
}

export function flameStretch(speed: number): number {
  return Math.max(0, Math.min(2.2, Math.abs(speed) * 0.012));
}

const HAZE_S = 7;

/**
 * When the pipes smoke: a haze after starting up, and a short puff on a throttle blip, a lift-off,
 * a gear change or a flame.
 */
export class ExhaustSmoke {
  /** How dense the puffs now due are, 0-1. */
  opacity = 0;
  private running = false;
  private haze = 0;
  private puffing = 0;
  private cooldown = 0;
  private throttle = 0;
  private gear = 0;
  private due = 0;

  pop(kind: "bang" | "pop" | "crack"): void {
    if (this.running) this.puffing = Math.max(this.puffing, kind === "bang" ? 0.35 : 0.18);
  }

  /** Returns how many puffs each pipe owes this frame. */
  update(dt: number, state: { ignition: boolean; throttle: number; gear?: number }): number {
    const gear = state.gear ?? 0;
    if (!state.ignition) {
      this.running = false;
      this.haze = this.puffing = this.due = 0;
      this.throttle = state.throttle;
      if (gear) this.gear = gear;
      return 0;
    }
    if (!this.running) {
      this.running = true;
      this.haze = HAZE_S;
      this.throttle = state.throttle;
    }
    this.cooldown -= dt;
    const shifted = gear !== 0 && this.gear !== 0 && gear !== this.gear;
    if (gear) this.gear = gear;
    const stabbed = Math.abs(state.throttle - this.throttle) > 0.4 && this.cooldown <= 0;
    this.throttle += (state.throttle - this.throttle) * (1 - Math.exp(-dt / 0.2));
    if (shifted || stabbed) {
      this.puffing = Math.max(this.puffing, 0.25);
      this.cooldown = 0.6;
    }
    const cold = this.haze / HAZE_S;
    const rate = (this.haze > 0 ? 3 + 9 * cold : 0) + (this.puffing > 0 ? 28 : 0);
    this.opacity = this.puffing > 0 ? 0.3 : 0.1 + 0.14 * cold;
    this.haze = Math.max(0, this.haze - dt);
    this.puffing = Math.max(0, this.puffing - dt);
    if (!rate) return (this.due = 0);
    this.due = Math.min(3, this.due + rate * dt);
    const whole = Math.floor(this.due);
    this.due -= whole;
    return whole;
  }
}

const FLAME_NOISE = `
  float hash3(vec3 p) {
    p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3));
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float noise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float n000 = hash3(i + vec3(0.0, 0.0, 0.0));
    float n100 = hash3(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash3(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash3(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash3(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash3(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash3(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash3(i + vec3(1.0, 1.0, 1.0));
    return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y), mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
  }
  float fbm(vec3 p) {
    float v = 0.0;
    float a = 0.55;
    for (int i = 0; i < 4; i++) {
      v += a * noise3(p);
      p = p * 2.1 + vec3(7.3, 2.1, 4.7);
      a *= 0.55;
    }
    return v;
  }
`;

/**
 * The axial tongue: a plane whose length runs along the pipe axis and whose width billboards
 * toward the camera. It fades out as the camera swings round behind the pipe (there the length
 * foreshortens to nothing), handing over to the camera-facing burst sprite.
 */
function makeFlameMaterial(additive: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    premultipliedAlpha: !additive,
    side: THREE.DoubleSide,
    uniforms: {
      uHeat: { value: 0 },
      uTime: { value: 0 },
      uSeed: { value: 0 },
      uStretch: { value: 0 },
      uSize: { value: 1 },
      uWobble: { value: 1 },
      uCurl: { value: 0 },
      uRadius: { value: 0.04 },
      uDir: { value: new THREE.Vector3(0, 0, -1) },
      uOrigin: { value: new THREE.Vector3() },
      uCam: { value: new THREE.Vector3() },
      uCore: { value: additive ? 1 : 0 },
    },
    vertexShader: `
      uniform vec3 uDir;
      uniform vec3 uOrigin;
      uniform vec3 uCam;
      uniform float uStretch;
      uniform float uSize;
      uniform float uRadius;
      uniform float uCurl;
      uniform float uHeat;
      uniform float uWobble;
      uniform float uTime;
      uniform float uCore;
      varying vec2 vUv;
      varying float vAlong;
      varying float vBehind;
      void main() {
        vUv = uv;
        vec3 dir = normalize(uDir);
        vec3 toCam = uCam - uOrigin;
        float camLen = length(toCam);
        toCam = camLen > 0.0001 ? toCam / camLen : vec3(0.0, 0.0, 1.0);
        // 1 when the camera looks straight down the pipe (from behind): the tongue is edge-on.
        vBehind = smoothstep(0.62, 0.96, abs(dot(dir, toCam)));
        vec3 side = cross(dir, toCam);
        float sl = length(side);
        if (sl < 0.001) side = cross(dir, vec3(0.0, 1.0, 0.0));
        sl = length(side);
        side = sl > 0.001 ? side / sl : vec3(1.0, 0.0, 0.0);
        float along = uv.y;
        vAlong = along;
        float width = uRadius * mix(2.0, 2.8, uCore);
        // 3-6x pipe diameter for a pop, up to ~10x for a bang (diameter = 2 * radius).
        float len = uRadius * (5.0 + 17.0 * uSize);
        float swell = sin(along * 3.14159);
        float pinch = mix(0.35, 1.0, smoothstep(0.0, 0.16, along));
        float taper = 1.0 - smoothstep(0.55, 1.0, along);
        float wobble = sin(along * 9.0 - uTime * 55.0 + uWobble * 4.0) * (0.08 + 0.12 * uWobble) * along * uRadius;
        float curl = uCurl * along * along * uRadius * 1.4;
        vec3 p = uOrigin;
        p += side * ((uv.x - 0.5) * width * pinch * (0.3 + 0.95 * swell) * taper + wobble + curl);
        // length runs out along the pipe axis, in car space; speed stretches it further back.
        p += dir * (along * len * uHeat + along * along * uStretch * len * 0.6);
        // buoyancy: the tips drift up in car space.
        p.y += along * along * uRadius * (0.6 + 1.6 * uHeat) * (0.7 + 0.3 * uWobble);
        p += toCam * (1.0 - abs(uv.x - 0.5) * 2.0) * uRadius * 0.06 * (1.0 - uCore);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: `
      uniform float uHeat;
      uniform float uTime;
      uniform float uSeed;
      uniform float uWobble;
      uniform float uSize;
      uniform float uCore;
      varying vec2 vUv;
      varying float vAlong;
      varying float vBehind;
      ${FLAME_NOISE}
      void main() {
        float along = clamp(vAlong, 0.0, 1.0);
        float across = abs(vUv.x - 0.5) * 2.0;
        vec3 np = vec3(vUv.x * 3.0 + uSeed, along * 2.4 - uTime * (8.0 + 3.0 * uWobble), uSeed * 0.37 + uTime * 1.8);
        float n = fbm(np);
        float n2 = fbm(np * 2.1 + vec3(4.1, -uTime * 5.0, 2.3));
        // ragged, noise-eaten envelope, widest at the mouth and thinning to nothing at the tip.
        float env = mix(0.98, 0.0, smoothstep(0.12, 1.0, along));
        float edge = env + 0.32 * n + 0.18 * n2 - across;
        float body = smoothstep(0.0, 0.16, edge);
        // separate tongues: stripes down the length that lick and break up in the noise.
        float lobes = 0.5 + 0.5 * sin(vUv.x * 18.85 + n * 5.0 - along * 4.0 + uSeed);
        body *= mix(0.3, 1.0, smoothstep(0.2, 0.8, lobes));
        float tip = 1.0 - smoothstep(0.55 + 0.25 * uSize, 1.0, along + 0.12 * n2);
        float mouth = smoothstep(0.0, 0.06, along);
        float core = (1.0 - smoothstep(0.0, 0.22, along)) * (1.0 - smoothstep(0.0, 0.6, across));
        float flicker = 0.82 + 0.18 * sin(uTime * 83.0 + uSeed * 6.3) * sin(uTime * 47.0 + uSeed * 2.1);
        float heat = uHeat * flicker;
        float behind = mix(1.0, 0.3, vBehind);

        vec3 blueWhite = vec3(0.66, 0.82, 1.0);
        vec3 yellow = vec3(1.0, 0.8, 0.3);
        vec3 orange = vec3(1.0, 0.34, 0.06);
        vec3 darkRed = vec3(0.5, 0.05, 0.02);
        vec3 smoke = vec3(0.09, 0.08, 0.08);

        if (uCore > 0.5) {
          // blue-white core, only right at the mouth.
          float base = 1.0 - smoothstep(0.15, 0.45, along);
          float alpha = body * tip * mouth * heat * behind * (0.5 + 0.5 * core) * base;
          vec3 color = mix(yellow, blueWhite, core) * (2.6 + 2.2 * core);
          gl_FragColor = vec4(color * alpha, 0.0);
        } else {
          float smokeMask = smoothstep(0.78, 1.0, along) * (1.0 - core);
          vec3 flame = mix(yellow, orange, smoothstep(0.12, 0.5, along));
          flame = mix(flame, darkRed, smoothstep(0.45, 0.88, along));
          flame *= (1.15 + 0.7 * n2);
          vec3 color = mix(flame, smoke, smokeMask * 0.8);
          float alpha = body * tip * mouth * heat * behind * mix(0.78, 0.3, smokeMask);
          float fade = 1.0 - smoothstep(0.7, 1.0, along);
          alpha *= mix(1.0, fade, 0.6);
          gl_FragColor = vec4(color * alpha, alpha * 0.9);
        }
      }`,
  });
}

/**
 * The burst: a round, camera-facing sprite at the mouth with a radial noise flare. It is what
 * reads from directly behind, where the axial tongue is edge-on. It fades in as the camera
 * lines up with the pipe axis.
 */
function makeBurstMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uHeat: { value: 0 },
      uTime: { value: 0 },
      uSeed: { value: 0 },
      uSize: { value: 1 },
      uRadius: { value: 0.04 },
      uDir: { value: new THREE.Vector3(0, 0, -1) },
      uOrigin: { value: new THREE.Vector3() },
      uCam: { value: new THREE.Vector3() },
    },
    vertexShader: `
      uniform vec3 uDir;
      uniform vec3 uOrigin;
      uniform vec3 uCam;
      uniform float uHeat;
      uniform float uSize;
      uniform float uRadius;
      varying vec2 vUv;
      varying float vBehind;
      void main() {
        vUv = uv;
        vec3 toCam = uCam - uOrigin;
        float camLen = length(toCam);
        toCam = camLen > 0.0001 ? toCam / camLen : vec3(0.0, 0.0, 1.0);
        vBehind = smoothstep(0.45, 0.9, abs(dot(normalize(uDir), toCam)));
        vec3 right = cross(vec3(0.0, 1.0, 0.0), toCam);
        float rl = length(right);
        right = rl > 0.001 ? right / rl : vec3(1.0, 0.0, 0.0);
        vec3 up = cross(toCam, right);
        // round flare, 2-3x the pipe radius (bigger while the pop is hot).
        float r = uRadius * (1.9 + 1.1 * uSize) * (0.55 + 0.45 * uHeat);
        vec3 p = uOrigin + right * ((uv.x - 0.5) * r * 2.0) + up * ((uv.y - 0.5) * r * 2.0);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: `
      uniform float uHeat;
      uniform float uTime;
      uniform float uSeed;
      varying vec2 vUv;
      varying float vBehind;
      ${FLAME_NOISE}
      void main() {
        vec2 q = (vUv - 0.5) * 2.0;
        float r = length(q);
        float ang = atan(q.y, q.x);
        float n = fbm(vec3(cos(ang) * 1.8 + uSeed, sin(ang) * 1.8, uTime * 2.5));
        float n2 = fbm(vec3(q * 3.0, uTime * 1.3 + uSeed));
        float rays = 0.5 + 0.5 * sin(ang * 7.0 + n * 5.0 + uTime * 4.0);
        float flare = 1.0 - smoothstep(0.15, 1.0, r + n * 0.35 - 0.1);
        flare *= mix(0.55, 1.0, rays);
        flare *= 1.0 - smoothstep(0.8, 1.2, r);
        vec3 c = mix(vec3(0.66, 0.82, 1.0), vec3(1.0, 0.72, 0.28), smoothstep(0.0, 0.45, r));
        c = mix(c, vec3(1.0, 0.3, 0.05), smoothstep(0.4, 0.9, r));
        float alpha = flare * uHeat * vBehind * (0.9 + 0.4 * n2);
        gl_FragColor = vec4(c * alpha * (2.0 + 1.5 * n2), alpha);
      }`,
  });
}

export class ExhaustFlames {
  readonly group = new THREE.Group();
  private readonly coreMat: THREE.ShaderMaterial;
  private readonly outerMat: THREE.ShaderMaterial;
  private readonly burstMat: THREE.ShaderMaterial;
  private readonly geometry: THREE.PlaneGeometry;
  private readonly light: THREE.PointLight;
  private readonly outlets: { origin: THREE.Vector3; dir: THREE.Vector3; radius: number; core: THREE.Mesh; outer: THREE.Mesh; burst: THREE.Mesh }[] = [];
  private readonly tmpOrigin = new THREE.Vector3();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpCam = new THREE.Vector3();
  private heat = 0;
  private decay = 10;
  private size = 1;
  private seed = 1;
  private wobble = 1;
  private curl = 0;
  private stretch = 0;
  private popId = 1;

  constructor(outlets: readonly ExhaustOutlet[]) {
    this.geometry = new THREE.PlaneGeometry(1, 1, 1, 8);
    this.coreMat = preserveSignal(makeFlameMaterial(true));
    this.outerMat = makeFlameMaterial(false);
    // the flash at the mouth glows
    this.burstMat = emitAdditive(makeBurstMaterial(), 0.6);
    const center = new THREE.Vector3();
    for (const outlet of outlets) center.add(outlet.position);
    if (outlets.length > 0) center.multiplyScalar(1 / outlets.length);
    // capped so it just warms the bumper and the road right behind the car, not the whole scene.
    this.light = new THREE.PointLight(0xff8a43, 0, 2.5, 2);
    this.light.position.copy(center);
    this.group.add(this.light);

    for (const outlet of outlets) {
      const origin = outlet.position.clone();
      const dir = outlet.direction.clone().normalize();
      const core = new THREE.Mesh(this.geometry, this.coreMat);
      const outer = new THREE.Mesh(this.geometry, this.outerMat);
      const burst = new THREE.Mesh(this.geometry, this.burstMat);
      core.frustumCulled = false;
      outer.frustumCulled = false;
      burst.frustumCulled = false;
      core.renderOrder = 3;
      outer.renderOrder = 2;
      burst.renderOrder = 3;
      core.visible = false;
      outer.visible = false;
      burst.visible = false;
      core.position.set(0, 0, 0);
      outer.position.set(0, 0, 0);
      burst.position.set(0, 0, 0);
      const bind = (mesh: THREE.Mesh, seedOffset: number) => {
        mesh.onBeforeRender = (_renderer, _scene, camera) => {
          const mat = mesh.material as THREE.ShaderMaterial;
          const u = mat.uniforms;
          u.uSeed.value = this.seed + seedOffset;
          u.uRadius.value = outlet.radius;
          u.uOrigin.value.copy(origin);
          u.uDir.value.copy(dir);
          camera.getWorldPosition(this.tmpCam);
          const parent = mesh.parent;
          if (parent) parent.worldToLocal(this.tmpCam);
          u.uCam.value.copy(this.tmpCam);
          mat.uniformsNeedUpdate = true;
        };
      };
      bind(core, 0.17);
      bind(outer, 0.63);
      bind(burst, 0.91);
      this.outlets.push({ origin, dir, radius: outlet.radius, core, outer, burst });
      this.group.add(burst, outer, core);
    }
  }

  trigger(kind: "bang" | "pop" | "crack"): void {
    this.burst(kind);
  }

  burst(kind: "bang" | "pop" | "crack"): void {
    this.popId++;
    let n = this.popId * 7;
    const rand = () => {
      const x = Math.sin(n++ * 127.1 + this.seed * 311.7) * 43758.5453;
      return x - Math.floor(x);
    };
    const pop = flamePop(kind, rand);
    if (pop.heat >= this.heat) {
      this.size = pop.size;
      this.decay = pop.decay;
      this.seed = pop.seed;
      this.wobble = pop.wobble;
      this.curl = pop.curl;
    }
    this.heat = Math.max(this.heat, pop.heat);
  }

  update(dt: number, time: number, speed = 0): void {
    this.heat *= Math.exp(-this.decay * dt);
    this.stretch = flameStretch(speed);
    const burning = this.heat > 0.02;
    this.coreMat.uniforms.uTime.value = time;
    this.outerMat.uniforms.uTime.value = time;
    this.coreMat.uniforms.uHeat.value = this.heat;
    this.outerMat.uniforms.uHeat.value = this.heat;
    this.coreMat.uniforms.uStretch.value = this.stretch;
    this.outerMat.uniforms.uStretch.value = this.stretch;
    this.coreMat.uniforms.uSize.value = this.size;
    this.outerMat.uniforms.uSize.value = this.size;
    this.coreMat.uniforms.uSeed.value = this.seed;
    this.outerMat.uniforms.uSeed.value = this.seed;
    this.coreMat.uniforms.uWobble.value = this.wobble;
    this.outerMat.uniforms.uWobble.value = this.wobble;
    this.coreMat.uniforms.uCurl.value = this.curl;
    this.outerMat.uniforms.uCurl.value = this.curl;
    this.burstMat.uniforms.uTime.value = time;
    this.burstMat.uniforms.uHeat.value = this.heat;
    this.burstMat.uniforms.uSeed.value = this.seed;
    this.burstMat.uniforms.uSize.value = this.size;

    for (const outlet of this.outlets) {
      outlet.core.visible = burning;
      outlet.outer.visible = burning;
      outlet.burst.visible = burning;
    }

    if (!burning) {
      this.light.intensity = 0;
      return;
    }
    const flicker = 0.72 + 0.28 * (0.5 + 0.5 * Math.sin(time * 83 + this.seed)) * (0.7 + 0.3 * Math.sin(time * 147 + this.seed * 0.4));
    // a quarter of the old shared intensity: lights the bumper and the road just behind the car.
    this.light.intensity = 2.25 * this.heat ** 1.7 * flicker;
    if (this.outlets.length > 0) {
      this.tmpOrigin.set(0, 0, 0);
      this.tmpDir.set(0, 0, 0);
      for (const outlet of this.outlets) {
        this.tmpOrigin.add(outlet.origin);
        this.tmpDir.add(outlet.dir);
      }
      this.tmpOrigin.multiplyScalar(1 / this.outlets.length);
      this.tmpDir.normalize();
      this.light.position.copy(this.tmpOrigin).addScaledVector(this.tmpDir, 0.18 + 0.22 * this.size * this.heat);
    }
  }

  dispose(): void {
    this.geometry.dispose();
    this.coreMat.dispose();
    this.outerMat.dispose();
    this.burstMat.dispose();
    this.group.removeFromParent();
  }
}
