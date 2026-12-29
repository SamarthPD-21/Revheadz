import { uploadUsed } from "../../lib/cruise/uploadRange";
import * as THREE from "three";
import type { Tier } from "../../lib/cruise/graphicsQuality";
import { mulberry32 } from "../../lib/cruise/noise";
import type { SurfaceMaterial } from "../../lib/cruise/surfaceContact";
import { classifyBounds, expandBounds, type Bounds3, type Plane } from "../../lib/cruise/visibility";

export const SMOKE_CAPACITY = 480;

/** `soft` fades puffs into the ground and lets the headlights light them. */
export const SMOKE_TIERS: Record<Tier, { capacity: number; rate: number; soft: boolean }> = {
  low: { capacity: 96, rate: 0.3, soft: false },
  medium: { capacity: 220, rate: 0.6, soft: false },
  high: { capacity: SMOKE_CAPACITY, rate: 1, soft: true },
  ultra: { capacity: SMOKE_CAPACITY, rate: 1, soft: true },
};

/** What one tyre is doing, from the handling: slide and spin are 0-1, speed is m/s. */
export interface TyreState {
  slide: number;
  spin: number;
  locked: boolean;
  handbrake: boolean;
  brake: number;
  speed: number;
}

/** How hard a tyre is smoking, 0-1: spinning, sliding sideways or locked. */
export function tyreSmokeAmount(wheel: { front: boolean; driven: boolean }, s: TyreState): number {
  const moving = Math.abs(s.speed) > 3;
  const locked = moving && s.locked && (!s.handbrake || !wheel.front || s.brake > 0) ? 0.8 : 0;
  const sliding = !moving ? 0 : wheel.front ? Math.max(0, (s.slide - 0.7) / 0.3) * 0.4 : Math.max(0, (s.slide - 0.35) / 0.45);
  const spinning = wheel.driven ? Math.max(0, (s.spin - 0.25) / 0.6) : 0;
  return Math.min(1, Math.max(locked, sliding, spinning));
}

/** Puffs a second from one wheel. */
export function tyreSmokeRate(amount: number, speed: number): number {
  return amount > 0 ? amount * (16 + Math.min(60, Math.abs(speed)) * 0.7) : 0;
}

export interface SmokeLook {
  color: THREE.Color;
  opacity: number;
  size: number;
  life: number;
}

const DRY = new THREE.Color().setRGB(0.9, 0.9, 0.92, THREE.SRGBColorSpace);
const SPRAY = new THREE.Color().setRGB(0.64, 0.71, 0.8, THREE.SRGBColorSpace);

/** Thick white smoke off a dry road, a thin spray-coloured mist off a wet one. Written into `out`. */
export function tyreSmokeLook(wet: number, out: SmokeLook): SmokeLook {
  const w = Math.min(1, Math.max(0, wet));
  out.color.copy(DRY).lerp(SPRAY, w);
  out.opacity = 0.52 - 0.18 * w;
  out.size = 0.7 - 0.25 * w;
  out.life = 2.4 - 1.3 * w;
  return out;
}

/** Dust, powder or spray off a loose surface or water, written into `out`. */
export function surfaceSmokeLook(m: SurfaceMaterial, wet: number, out: SmokeLook): SmokeLook {
  const w = Math.min(1, Math.max(0, wet));
  out.color.setHex(m.color, THREE.SRGBColorSpace);
  if (m.id === 6) {
    out.opacity = 0.55;
    out.size = 0.55;
    out.life = m.life;
  } else if (m.id === 5) {
    out.opacity = 0.46;
    out.size = 0.82;
    out.life = m.life;
  } else {
    out.opacity = 0.36 - 0.18 * w;
    out.size = 0.62 + 0.24 * m.rut;
    out.life = m.life * (1 - Math.min(0.55, w * 0.5));
  }
  return out;
}

/** A puff's share of its opacity at an age: quickly in, slowly out. */
export function smokeAlpha(age: number, life: number): number {
  const t = age / life;
  if (t <= 0 || t >= 1) return 0;
  return Math.min(1, t * 10) * (1 - t) ** 1.4;
}

function puffTexture(): THREE.DataTexture {
  const size = 64, cells = 8;
  const rand = mulberry32(41);
  const grid = Array.from({ length: (cells + 1) ** 2 }, () => rand());
  const noise = (x: number, y: number) => {
    const ix = Math.min(cells - 1, Math.floor(x)), iy = Math.min(cells - 1, Math.floor(y));
    const fx = x - ix, fy = y - iy;
    const at = (i: number, j: number) => grid[j * (cells + 1) + i];
    const top = at(ix, iy) + (at(ix + 1, iy) - at(ix, iy)) * fx;
    const under = at(ix, iy + 1) + (at(ix + 1, iy + 1) - at(ix, iy + 1)) * fx;
    return top + (under - top) * fy;
  };
  const data = new Uint8Array(size * size * 4).fill(255);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2) / (size / 2);
      const n = 0.65 * noise((x / size) * cells * 0.6, (y / size) * cells * 0.6) + 0.35 * noise((x / size) * cells, (y / size) * cells);
      const edge = Math.min(1, Math.max(0, (1 - r) / 0.75));
      data[(y * size + x) * 4 + 3] = Math.round(255 * Math.min(1, edge * edge * (3 - 2 * edge) * (0.45 + n)));
    }
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

const VERTEX = `
  attribute vec3 iCentre;
  attribute vec4 iData;
  attribute vec3 iColor;
  uniform float uSoft, uLampPower;
  uniform vec3 uLight, uSunDir, uLampPos, uLampDir, uLampColor;
  varying vec3 vColor;
  varying vec2 vUv, vCorner, vSun;
  varying float vAlpha, vHeight;
  #include <fog_pars_vertex>
  void main() {
    float size = iData.x;
    vec3 centre = iCentre;
    // without the soft fade a puff sits clear of the road, so no hard line cuts across it
    if (uSoft < 0.5) centre.y = max(centre.y, iData.w + size * 0.4);
    vec4 mvPosition = modelViewMatrix * vec4(centre, 1.0);
    vec2 corner = position.xy;
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vHeight = centre.y + (right.y * corner.x + up.y * corner.y) * size - iData.w;
    float c = cos(iData.z), s = sin(iData.z);
    vUv = mat2(c, s, -s, c) * corner + 0.5;
    vCorner = corner * 2.0;
    vSun = (viewMatrix * vec4(uSunDir, 0.0)).xy;
    // puffs right at the lens fade away rather than filling the screen
    vAlpha = iData.y * smoothstep(0.8, 3.5, -mvPosition.z);
    vec3 toPuff = centre - uLampPos;
    float reach = max(length(toPuff), 0.001);
    float cone = smoothstep(0.8, 0.96, dot(toPuff / reach, uLampDir));
    vColor = iColor * (uLight + uLampColor * (uLampPower * cone / (1.0 + 0.015 * reach * reach)));
    mvPosition.xy += corner * size;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const FRAGMENT = `
  uniform sampler2D uMap;
  uniform float uSoft;
  varying vec3 vColor;
  varying vec2 vUv, vCorner, vSun;
  varying float vAlpha, vHeight;
  #include <fog_pars_fragment>
  void main() {
    float a = texture2D(uMap, vUv).a * vAlpha;
    if (uSoft > 0.5) a *= smoothstep(0.0, 0.45, vHeight);
    if (a < 0.008) discard;
    gl_FragColor = vec4(vColor * (1.0 + uSoft * 0.22 * dot(vCorner, vSun)), a);
    #include <fog_fragment>
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * Soft puffs that always face the camera: one instanced quad, drawn from a fixed ring of slots,
 * so the newest puff takes the oldest one's place. Nothing is allocated once it is built.
 */
export class Smoke {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private readonly map = puffTexture();
  private readonly pos = new Float32Array(SMOKE_CAPACITY * 3);
  private readonly vel = new Float32Array(SMOKE_CAPACITY * 3);
  private readonly color = new Float32Array(SMOKE_CAPACITY * 3);
  private readonly age = new Float32Array(SMOKE_CAPACITY);
  private readonly life = new Float32Array(SMOKE_CAPACITY);
  private readonly size = new Float32Array(SMOKE_CAPACITY);
  private readonly opacity = new Float32Array(SMOKE_CAPACITY);
  private readonly ground = new Float32Array(SMOKE_CAPACITY);
  private readonly slope = new Float32Array(SMOKE_CAPACITY * 2);
  private readonly centres = new THREE.InstancedBufferAttribute(new Float32Array(SMOKE_CAPACITY * 3), 3).setUsage(THREE.DynamicDrawUsage);
  private readonly data = new THREE.InstancedBufferAttribute(new Float32Array(SMOKE_CAPACITY * 4), 4).setUsage(THREE.DynamicDrawUsage);
  private readonly tints = new THREE.InstancedBufferAttribute(new Float32Array(SMOKE_CAPACITY * 3), 3).setUsage(THREE.DynamicDrawUsage);
  /** Part-puffs owed to each source: up to four wheels. */
  private readonly due = new Float32Array(4);
  /** Separate budgets so exhaust and loose-ground plumes never starve tyre smoke. */
  private readonly exhaustDue = new Float32Array(4);
  private readonly surfaceDue = new Float32Array(4);
  private tier: Tier = "medium";
  private next = 0;
  private readonly bounds: Bounds3 = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity };
  private readonly sphere = new THREE.Sphere();
  private warmed = false;
  /** Packed puffs not yet sent to the GPU. */
  private stale = false;

  constructor() {
    const geometry = new THREE.InstancedBufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0]), 3));
    geometry.setIndex([0, 1, 2, 0, 2, 3]);
    geometry.setAttribute("iCentre", this.centres);
    geometry.setAttribute("iData", this.data);
    geometry.setAttribute("iColor", this.tints);
    geometry.instanceCount = 0;
    this.mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial({
      name: "Smoke",
      transparent: true,
      depthWrite: false,
      fog: true,
      uniforms: {
        ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
        uMap: { value: this.map },
        uSoft: { value: 0 },
        uLight: { value: new THREE.Color(0.7, 0.7, 0.7) },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uLampPos: { value: new THREE.Vector3() },
        uLampDir: { value: new THREE.Vector3(1, 0, 0) },
        uLampColor: { value: new THREE.Color() },
        uLampPower: { value: 0 },
      },
      vertexShader: VERTEX,
      fragmentShader: FRAGMENT,
    }));
    this.mesh.frustumCulled = false;
    // over the skid marks, under the exhaust flames
    this.mesh.renderOrder = 1.5;
  }

  setTier(tier: Tier): void {
    this.tier = tier;
    const { capacity, soft } = SMOKE_TIERS[tier];
    this.life.fill(0, capacity);
    this.next %= capacity;
    this.mesh.material.uniforms.uSoft.value = soft ? 1 : 0;
    if (!soft) this.mesh.material.uniforms.uLampPower.value = 0;
  }

  /** How many whole puffs a source giving `rate` a second owes this frame, thinned for the tier. */
  spend(source: number, rate: number, dt: number): number {
    return this.claim(this.due, source, rate, dt);
  }

  /** Exhaust puffs, budgeted apart from the tyres and loose-ground dust. */
  spendExhaust(slot: number, rate: number, dt: number): number {
    const i = slot & 3;
    if (rate <= 0) return 0;
    const owed = Math.min(4, this.exhaustDue[i] + rate * SMOKE_TIERS[this.tier].rate * dt);
    const whole = Math.floor(owed);
    this.exhaustDue[i] = owed - whole;
    return whole;
  }

  /** Suspended dust, powder or spray owed by a wheel, budgeted apart from tyre smoke. */
  spendSurface(wheel: number, rate: number, dt: number): number {
    return this.claim(this.surfaceDue, wheel, rate, dt);
  }

  private claim(due: Float32Array, slot: number, rate: number, dt: number): number {
    const i = slot & 3;
    if (rate <= 0) return (due[i] = 0);
    const owed = Math.min(4, due[i] + rate * SMOKE_TIERS[this.tier].rate * dt);
    const whole = Math.floor(owed);
    due[i] = owed - whole;
    return whole;
  }

  /** Drops every live puff and its owed budget, for a reset or restore. */
  clear(): void {
    this.life.fill(0);
    this.age.fill(0);
    this.due.fill(0);
    this.exhaustDue.fill(0);
    this.surfaceDue.fill(0);
    this.next = 0;
    this.mesh.geometry.instanceCount = 0;
  }

  /** `ground` is the height of the road under the puff, `gx` and `gz` its rise per metre. */
  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, opacity: number, color: THREE.Color, ground: number, gx: number, gz: number): void {
    const i = this.next;
    this.next = (i + 1) % SMOKE_TIERS[this.tier].capacity;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz;
    this.color[i * 3] = color.r; this.color[i * 3 + 1] = color.g; this.color[i * 3 + 2] = color.b;
    this.age[i] = 0;
    this.life[i] = life;
    this.size[i] = size;
    this.opacity[i] = opacity;
    this.ground[i] = ground;
    this.slope[i * 2] = gx;
    this.slope[i * 2 + 1] = gz;
  }

  /** Moves every puff on, easing it into the wind, and packs the live ones for drawing. */
  update(dt: number, windX: number, windZ: number, cullPlanes?: readonly Plane[], reflectionPlanes?: readonly Plane[]): void {
    const ease = 1 - Math.exp(-1.8 * dt);
    const centres = this.centres.array as Float32Array;
    const data = this.data.array as Float32Array;
    const tints = this.tints.array as Float32Array;
    const { pos, vel } = this;
    const capacity = SMOKE_TIERS[this.tier].capacity;
    let n = 0;
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    // newest first: from behind the car that is roughly far to near
    for (let k = 1; k <= capacity; k++) {
      const i = (this.next - k + capacity) % capacity;
      if (this.age[i] >= this.life[i]) continue;
      this.age[i] += dt;
      if (this.age[i] >= this.life[i]) continue;
      const p = i * 3;
      vel[p] += (windX - vel[p]) * ease;
      vel[p + 1] += (0.45 - vel[p + 1]) * ease;
      vel[p + 2] += (windZ - vel[p + 2]) * ease;
      pos[p] += vel[p] * dt;
      pos[p + 1] += vel[p + 1] * dt;
      pos[p + 2] += vel[p + 2] * dt;
      this.ground[i] += (this.slope[i * 2] * vel[p] + this.slope[i * 2 + 1] * vel[p + 2]) * dt;
      const left = 1 - this.age[i] / this.life[i];
      const x = pos[p], y = pos[p + 1], z = pos[p + 2];
      const size = this.size[i] * (1 + 2.8 * (1 - left * left));
      centres[n * 3] = x;
      centres[n * 3 + 1] = y;
      centres[n * 3 + 2] = z;
      data[n * 4] = size;
      data[n * 4 + 1] = this.opacity[i] * smokeAlpha(this.age[i], this.life[i]);
      data[n * 4 + 2] = i * 2.4 + this.age[i] * (i % 2 ? 0.5 : -0.5);
      data[n * 4 + 3] = this.ground[i];
      tints[n * 3] = this.color[p];
      tints[n * 3 + 1] = this.color[p + 1];
      tints[n * 3 + 2] = this.color[p + 2];
      if (x - size < minX) minX = x - size; if (x + size > maxX) maxX = x + size;
      if (y - size < minY) minY = y - size; if (y + size > maxY) maxY = y + size;
      if (z - size < minZ) minZ = z - size; if (z + size > maxZ) maxZ = z + size;
      n++;
    }
    this.mesh.geometry.instanceCount = n;
    if (!n) {
      if (this.warmed) { this.mesh.visible = false; return; }
      this.warmed = true;
      this.mesh.visible = true;
      return;
    }
    this.warmed = true;
    const b = this.bounds;
    b.minX = minX; b.minY = minY; b.minZ = minZ; b.maxX = maxX; b.maxY = maxY; b.maxZ = maxZ;
    expandBounds(b, 0.5);
    this.sphere.center.set((b.minX + b.maxX) * 0.5, (b.minY + b.maxY) * 0.5, (b.minZ + b.maxZ) * 0.5);
    this.sphere.radius = Math.hypot(b.maxX - this.sphere.center.x, b.maxY - this.sphere.center.y, b.maxZ - this.sphere.center.z);
    this.mesh.geometry.boundingSphere = this.sphere;
    this.mesh.frustumCulled = true;
    this.stale = true;
    this.cull(cullPlanes, reflectionPlanes);
  }

  /** Shows the puffs if a view can see them and sends up what changed, without ageing anything. */
  cull(cullPlanes?: readonly Plane[], reflectionPlanes?: readonly Plane[]): void {
    const n = this.mesh.geometry.instanceCount;
    if (!n) return;
    const b = this.bounds;
    const mainOut = cullPlanes ? classifyBounds(cullPlanes, b) === "outside" : false;
    const reflOut = reflectionPlanes ? classifyBounds(reflectionPlanes, b) === "outside" : false;
    const hidden = mainOut && (reflectionPlanes ? reflOut : true);
    this.mesh.visible = !hidden;
    if (hidden || !this.stale) return;
    this.stale = false;
    uploadUsed(this.centres, n);
    uploadUsed(this.data, n);
    uploadUsed(this.tints, n);
  }

  /** The daylight or moonlight on the puffs. */
  light(sun: THREE.DirectionalLight, hemi: THREE.HemisphereLight): void {
    const u = this.mesh.material.uniforms;
    const direct = sun.intensity * 0.6;
    const ambient = hemi.intensity * 1.4;
    (u.uLight.value as THREE.Color).setRGB(
      (sun.color.r * direct + hemi.color.r * ambient) / Math.PI,
      (sun.color.g * direct + hemi.color.g * ambient) / Math.PI,
      (sun.color.b * direct + hemi.color.b * ambient) / Math.PI,
    );
    (u.uSunDir.value as THREE.Vector3).copy(sun.position).sub(sun.target.position).normalize();
  }

  /** The headlights; `power` 0 with them off. */
  lamps(position: THREE.Vector3, target: THREE.Vector3, color: THREE.Color, power: number): void {
    const u = this.mesh.material.uniforms;
    u.uLampPower.value = SMOKE_TIERS[this.tier].soft ? power : 0;
    if (!power) return;
    (u.uLampPos.value as THREE.Vector3).copy(position);
    (u.uLampDir.value as THREE.Vector3).copy(target).sub(position).normalize();
    (u.uLampColor.value as THREE.Color).copy(color);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.map.dispose();
  }
}
