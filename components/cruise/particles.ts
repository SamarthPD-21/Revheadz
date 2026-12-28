import { uploadSpan } from "../../lib/cruise/uploadRange";
import * as THREE from "three";

/**
 * Heavy ballistic particles thrown up by the wheels: grit off gravel, sand and snow. One pool
 * of points, drawn as round, soft-edged sprites that fall under gravity and bounce a little.
 */
export class Puffs {
  readonly points: THREE.Points<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly n: number;
  /** Every puff has died and the buffers already hold them faded out: nothing to upload. */
  private idle = false;
  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly col: Float32Array;
  private readonly size: Float32Array;
  private readonly startSize: Float32Array;
  private readonly alpha: Float32Array;
  private readonly age: Float32Array;
  private readonly life: Float32Array;
  private readonly start: Float32Array;
  private readonly grav: Float32Array;
  private readonly bounce: Float32Array;
  private readonly floor: Float32Array;
  private readonly drift: Float32Array;
  private readonly grow: Float32Array;
  private next = 0;

  constructor(count = 600) {
    this.n = count;
    this.pos = new Float32Array(count * 3);
    this.vel = new Float32Array(count * 3);
    this.col = new Float32Array(count * 3);
    this.size = new Float32Array(count);
    this.startSize = new Float32Array(count);
    this.alpha = new Float32Array(count);
    this.age = new Float32Array(count).fill(1);
    this.life = new Float32Array(count).fill(1);
    this.start = new Float32Array(count);
    this.grav = new Float32Array(count).fill(0.4);
    this.bounce = new Float32Array(count);
    this.floor = new Float32Array(count).fill(-1e9);
    this.drift = new Float32Array(count).fill(2.2);
    this.grow = new Float32Array(count).fill(0.9);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("aColor", new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("aSize", new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("aAlpha", new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.points = new THREE.Points(
      g,
      new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        fog: true,
        uniforms: { ...THREE.UniformsLib.fog, uScale: { value: 400 }, uLight: { value: 1 } },
        vertexShader: `
          attribute vec3 aColor;
          attribute float aSize;
          attribute float aAlpha;
          varying vec3 vColor;
          varying float vAlpha;
          uniform float uScale;
          #include <fog_pars_vertex>
          void main() {
            vColor = aColor;
            vAlpha = aAlpha;
            vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
            gl_PointSize = aSize * uScale / max(0.5, -mvPosition.z);
            gl_Position = projectionMatrix * mvPosition;
            #include <fog_vertex>
          }`,
        fragmentShader: `
          varying vec3 vColor;
          varying float vAlpha;
          uniform float uLight;
          #include <fog_pars_fragment>
          void main() {
            float r = length(gl_PointCoord - 0.5) * 2.0;
            float a = vAlpha * smoothstep(1.0, 0.2, r);
            if (a < 0.01) discard;
            gl_FragColor = vec4(vColor * uLight, a);
            #include <fog_fragment>
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
      }),
    );
    this.points.frustumCulled = false;
  }

  /**
   * Throws one particle from a point with a velocity (m/s), lasting `life` s, growing from `size` m.
   * Optional gravity, restitution, floor height, growth and air drag tune heavy grit versus sparks.
   */
  emit(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number, color: THREE.Color, opacity: number, gravity = 0.4, bounce = 0, floor = -1e9, grow = 0.9, drag = 2.2): void {
    const i = this.next;
    this.next = (this.next + 1) % this.n;
    const k = i * 3;
    this.pos[k] = x; this.pos[k + 1] = y; this.pos[k + 2] = z;
    this.vel[k] = vx; this.vel[k + 1] = vy; this.vel[k + 2] = vz;
    this.col[k] = color.r; this.col[k + 1] = color.g; this.col[k + 2] = color.b;
    this.size[i] = size;
    this.startSize[i] = size;
    this.start[i] = opacity;
    this.age[i] = 0;
    this.life[i] = life;
    this.grav[i] = gravity;
    this.bounce[i] = bounce;
    this.floor[i] = floor;
    this.grow[i] = grow;
    this.drift[i] = drag;
  }

  /** Moves every puff on (slowing in the air, falling and settling), grows it and fades it out. */
  update(dt: number, light: number, viewportHeight: number, fovDeg: number): void {
    let active = false;
    let low = this.n, high = 0;
    for (let i = 0; i < this.n; i++) {
      if (this.age[i] >= this.life[i]) {
        this.alpha[i] = 0;
        continue;
      }
      low = Math.min(low, i);
      high = i + 1;
      active = true;
      const age = this.age[i] + dt;
      this.age[i] = age;
      const t = Math.min(1, age / this.life[i]);
      const k = i * 3;
      const drag = Math.exp(-this.drift[i] * dt);
      const gravity = this.grav[i];
      let vx = this.vel[k] * drag;
      let vy = this.vel[k + 1] * drag - gravity * dt;
      let vz = this.vel[k + 2] * drag;
      const x = this.pos[k] + vx * dt;
      let y = this.pos[k + 1] + vy * dt;
      const z = this.pos[k + 2] + vz * dt;
      const floor = this.floor[i];
      if (this.bounce[i] > 0 && y <= floor && vy < 0) {
        y = floor;
        vy = -vy * this.bounce[i];
        vx *= 0.55;
        vz *= 0.55;
        this.bounce[i] *= 0.45;
        if (this.bounce[i] < 0.08 || Math.abs(vy) < 0.55) {
          this.bounce[i] = 0;
          vy = 0;
          this.grav[i] = 0;
        }
      }
      this.vel[k] = vx; this.vel[k + 1] = vy; this.vel[k + 2] = vz;
      this.pos[k] = x; this.pos[k + 1] = y; this.pos[k + 2] = z;
      this.size[i] = this.startSize[i] * (1 + this.grow[i] * t);
      this.alpha[i] = this.start[i] * (1 - t) * Math.min(1, t * 8);
    }
    // (the points stay drawn, so their shader is ready before the first puff)
    if (!active && this.idle) return;
    this.idle = !active;
    const g = this.points.geometry;
    uploadSpan(g.getAttribute("position") as THREE.BufferAttribute, low, high);
    uploadSpan(g.getAttribute("aColor") as THREE.BufferAttribute, low, high);
    uploadSpan(g.getAttribute("aSize") as THREE.BufferAttribute, low, high);
    uploadSpan(g.getAttribute("aAlpha") as THREE.BufferAttribute, low, high);
    const m = this.points.material;
    m.uniforms.uLight.value = light;
    // a point of `size` m at 1 m away covers this many pixels
    m.uniforms.uScale.value = viewportHeight / (2 * Math.tan(THREE.MathUtils.degToRad(fovDeg) / 2));
  }

  /** Drops every particle and forces the next update to clear the buffers. */
  clear(): void {
    for (let i = 0; i < this.n; i++) {
      this.age[i] = 1;
      this.life[i] = 1;
      this.alpha[i] = 0;
    }
    this.next = 0;
    this.idle = false;
  }

  dispose(): void {
    this.points.geometry.dispose();
    this.points.material.dispose();
  }
}
