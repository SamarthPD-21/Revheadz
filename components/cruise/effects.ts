import * as THREE from "three";

/**
 * Skid marks: dark rubber left on the road where a tyre slides or spins (or ruts torn in the
 * ground off it). Each tyre lays a ribbon of quads behind it while it's sliding; they're kept
 * in one ring of segments, so the oldest fade out of existence as new ones are laid.
 */
export class SkidMarks {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>;
  private readonly max: number;
  private readonly pos: Float32Array;
  private readonly col: Float32Array;
  private next = 0;
  private filled = 0;
  /** Where each tyre's ribbon last reached, and how dark it was there (null: not laying one). */
  private readonly last = new Map<number, { l: THREE.Vector3; r: THREE.Vector3; a: number } | null>();

  constructor(segments = 3000) {
    this.max = segments;
    this.pos = new Float32Array(segments * 4 * 3);
    this.col = new Float32Array(segments * 4 * 4);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute("color", new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    const idx = new Uint32Array(segments * 6);
    for (let i = 0; i < segments; i++) idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3], i * 6);
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.setDrawRange(0, 0);
    this.mesh = new THREE.Mesh(
      g,
      new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
  }

  /**
   * A tyre at `at` (on the ground), heading along `fwd`, `width` wide, sliding this hard (0-1;
   * 0 lifts the ribbon). `ground` is the colour of what it marks.
   */
  lay(tyre: number, at: THREE.Vector3, fwd: THREE.Vector3, width: number, amount: number, ground: THREE.Color): void {
    const prev = this.last.get(tyre) ?? null;
    if (amount < 0.05) {
      this.last.set(tyre, null);
      return;
    }
    const side = new THREE.Vector3(-fwd.z, 0, fwd.x).multiplyScalar(width / 2);
    const l = at.clone().add(side);
    const r = at.clone().sub(side);
    l.y += 0.02;
    r.y += 0.02;
    const a = Math.min(0.75, amount * 0.85);
    if (!prev) {
      this.last.set(tyre, { l, r, a });
      return;
    }
    // a new segment every 25 cm or so
    if (prev.l.distanceToSquared(l) < 0.06) return;
    const i = this.next;
    this.next = (this.next + 1) % this.max;
    const p = this.pos;
    const corners = [prev.l, prev.r, r, l];
    corners.forEach((v, k) => p.set([v.x, v.y, v.z], (i * 4 + k) * 3));
    const alphas = [prev.a, prev.a, a, a];
    alphas.forEach((al, k) => this.col.set([ground.r, ground.g, ground.b, al], (i * 4 + k) * 4));
    const g = this.mesh.geometry;
    this.filled = Math.min(this.max, this.filled + 1);
    g.setDrawRange(0, this.filled * 6);
    g.attributes.position.needsUpdate = true;
    g.attributes.color.needsUpdate = true;
    this.last.set(tyre, { l, r, a });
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

/** A short hot core and a turbulent flame envelope, with light cast from each outlet. */
export class ExhaustFlames {
  readonly group = new THREE.Group();
  private readonly flames: { jet: THREE.Mesh; light: THREE.PointLight; radius: number }[] = [];
  private readonly geometry: THREE.LatheGeometry;
  private readonly material: THREE.ShaderMaterial;
  private heat = 0;
  private decay = 10;
  private size = 1;

  constructor(outlets: readonly ExhaustOutlet[]) {
    const profile = Array.from({ length: 17 }, (_, i) => {
      const t = i / 16;
      return new THREE.Vector2(Math.max(0.002, (1 + 1.05 * Math.sin(Math.PI * t)) * (1 - t)), t);
    });
    this.geometry = new THREE.LatheGeometry(profile, 16);
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      uniforms: { uHeat: { value: 0 }, uTime: { value: 0 } },
      vertexShader: `
        varying vec2 vUv;
        varying float vFacing;
        uniform float uTime;
        void main() {
          vUv = uv;
          vec3 p = position;
          float bend = uv.y * uv.y;
          p.x += sin(uv.y * 8.0 - uTime * 48.0) * bend * 0.28;
          p.z += cos(uv.y * 10.0 - uTime * 39.0) * bend * 0.22;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          vFacing = max(0.0, dot(normalize(normalMatrix * normal), normalize(-mv.xyz)));
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        varying vec2 vUv;
        varying float vFacing;
        uniform float uHeat;
        uniform float uTime;
        void main() {
          float flow = sin(vUv.y * 26.0 - uTime * 61.0 + sin(vUv.x * 6.283) * 2.3);
          float edge = smoothstep(0.0, 0.06, vUv.y) * (1.0 - smoothstep(0.36, 1.0, vUv.y));
          float core = 1.0 - smoothstep(0.0, 0.28, vUv.y);
          vec3 warm = mix(vec3(1.0, 0.20, 0.022), vec3(1.0, 0.74, 0.31), 1.0 - smoothstep(0.2, 0.68, vUv.y));
          vec3 color = mix(warm, vec3(0.36, 0.64, 1.0), core);
          float alpha = edge * (0.8 + 0.2 * flow) * (0.30 + 0.70 * vFacing) * uHeat;
          gl_FragColor = vec4(color * (2.1 + 1.3 * core), alpha);
        }`,
    });
    const axis = new THREE.Vector3(0, 1, 0);
    for (const outlet of outlets) {
      const jet = new THREE.Mesh(this.geometry, this.material);
      jet.position.copy(outlet.position);
      jet.quaternion.setFromUnitVectors(axis, outlet.direction);
      jet.visible = false;
      jet.frustumCulled = false;
      const light = new THREE.PointLight(0xff8a43, 0, 3.4, 2);
      light.position.copy(outlet.position).addScaledVector(outlet.direction, 0.24);
      this.flames.push({ jet, light, radius: outlet.radius });
      this.group.add(jet, light);
    }
  }

  burst(kind: "bang" | "pop" | "crack"): void {
    const [heat, decay, size] = kind === "bang" ? [1, 10, 0.84] : kind === "crack" ? [0.82, 15, 0.59] : [0.58, 20, 0.40];
    if (heat >= this.heat) {
      this.size = size;
      this.decay = decay;
    }
    this.heat = Math.max(this.heat, heat);
  }

  update(dt: number, time: number): void {
    this.heat *= Math.exp(-this.decay * dt);
    const burning = this.heat > 0.025;
    this.material.uniforms.uHeat.value = this.heat;
    this.material.uniforms.uTime.value = time;
    this.flames.forEach(({ jet, light, radius }, i) => {
      jet.visible = burning;
      light.intensity = 0;
      if (!burning) return;
      const flicker = 0.93 + 0.07 * Math.sin(time * 67 + i * 2.4);
      const width = radius * (0.72 + 0.28 * this.heat);
      const length = this.size * (0.21 + 0.79 * this.heat) * flicker;
      jet.scale.set(width, length, width);
      light.intensity = 11 * this.heat ** 1.65 * flicker / Math.sqrt(this.flames.length);
    });
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
    this.group.removeFromParent();
  }
}
