import * as THREE from "three";
import { FullScreenQuad, Pass } from "three/examples/jsm/postprocessing/Pass.js";
import { historyUsable, MIN_MOTION, motionSizes, shutterScale, wheelSweep, type MotionProfile } from "../../lib/cruise/motionVectors";

/** A wheel as the blur needs it: the hub that steers and rides, and the part that spins in it. */
export interface MovingWheel {
  node: THREE.Object3D;
  rotor: THREE.Object3D;
}

interface Spin {
  wheel: MovingWheel;
  node: THREE.Matrix4;
  turned: number;
  /** Where the hub and rotor are taken to have been, for this frame. */
  before: THREE.Matrix4;
  inverse: THREE.Matrix4;
}

interface Mover {
  source: THREE.Mesh;
  proxy: THREE.Mesh;
  spin: Spin | null;
  previous: THREE.Matrix4;
}

const QUAD_VERTEX = "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";

/** Shutter scaling, the small-motion threshold and the cap; packs velocity with view depth. */
const PACK = `
  uniform highp sampler2D tDepth;
  uniform vec2 uSize, uClip;
  uniform float uShutter, uCap;
  float viewDepth(float d) { return uClip.x * uClip.y / (uClip.y - d * (uClip.y - uClip.x)); }
  vec4 encodeMotion(vec2 uv, vec4 before, float z) {
    if (before.w <= 0.0) return vec4(0.0, 0.0, z, 1.0);
    vec2 v = (uv - (before.xy / before.w * 0.5 + 0.5)) * uSize * uShutter;
    float len = length(v);
    if (len < ${MIN_MOTION}) return vec4(0.0, 0.0, z, 1.0);
    return vec4(v * min(1.0, uCap / len), z, 1.0);
  }`;

const CAMERA_FRAGMENT = `${PACK}
  uniform mat4 uReproject;
  varying vec2 vUv;
  void main() {
    float d = texture2D(tDepth, vUv).r;
    gl_FragColor = encodeMotion(vUv, uReproject * vec4(vec3(vUv, d) * 2.0 - 1.0, 1.0), viewDepth(d));
  }`;

const MOVER_VERTEX = `
  uniform mat4 uPrevious;
  uniform vec3 uScale, uOffset;
  varying vec4 vBefore;
  void main() {
    vec4 p = vec4(position * uScale + uOffset, 1.0);
    vBefore = uPrevious * p;
    gl_Position = projectionMatrix * modelViewMatrix * p;
  }`;

// only where this surface is the one the scene drew; no depth buffer of its own
const MOVER_FRAGMENT = `${PACK}
  uniform vec2 uTarget;
  varying vec4 vBefore;
  void main() {
    vec2 uv = gl_FragCoord.xy / uTarget;
    float z = viewDepth(gl_FragCoord.z);
    float seen = viewDepth(texture2D(tDepth, uv).r);
    if (abs(z - seen) > 0.05 + 0.01 * seen) discard;
    gl_FragColor = encodeMotion(uv, vBefore, z);
  }`;

/** The fastest texel of a run along `uStep`. */
const TILE_FRAGMENT = `
  uniform sampler2D tMap;
  uniform vec2 uStep;
  uniform int uCount;
  void main() {
    ivec2 along = ivec2(uStep);
    ivec2 first = ivec2(gl_FragCoord.xy) * (ivec2(1) + along * (uCount - 1));
    ivec2 last = textureSize(tMap, 0) - 1;
    vec2 best = vec2(0.0);
    for (int i = 0; i < 16; i++) {
      if (i >= uCount) break;
      vec2 v = texelFetch(tMap, min(first + along * i, last), 0).rg;
      if (dot(v, v) > dot(best, best)) best = v;
    }
    gl_FragColor = vec4(best, 0.0, 1.0);
  }`;

const NEIGHBOUR_FRAGMENT = `
  uniform sampler2D tMap;
  void main() {
    ivec2 at = ivec2(gl_FragCoord.xy);
    ivec2 last = textureSize(tMap, 0) - 1;
    vec2 best = vec2(0.0);
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
      vec2 v = texelFetch(tMap, clamp(at + ivec2(x, y), ivec2(0), last), 0).rg;
      if (dot(v, v) > dot(best, best)) best = v;
    }
    gl_FragColor = vec4(best, 0.0, 1.0);
  }`;

const target = () => new THREE.WebGLRenderTarget(1, 1, {
  type: THREE.HalfFloatType,
  minFilter: THREE.NearestFilter,
  magFilter: THREE.NearestFilter,
  depthBuffer: false,
});

const quadMaterial = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>) =>
  new THREE.ShaderMaterial({ vertexShader: QUAD_VERTEX, fragmentShader, uniforms, depthTest: false, depthWrite: false });

/**
 * Where everything on screen was a moment ago: the still world from the scene's depth and the
 * camera's movement, the car's rigid parts from their own transforms, then the fastest movement in
 * each tile and its neighbours. Leaves the composer's buffers alone.
 */
export class VelocityPass extends Pass {
  readonly velocity = target();
  private readonly tileRows = target();
  private readonly tiles = target();
  readonly neighbours = target();
  private readonly shared = {
    tDepth: { value: null as THREE.Texture | null },
    uSize: { value: new THREE.Vector2(1, 1) },
    uClip: { value: new THREE.Vector2(0.1, 9000) },
    uShutter: { value: 0 },
    uCap: { value: 0 },
  };
  private readonly reproject = { value: new THREE.Matrix4() };
  private readonly moverUniforms = {
    ...this.shared,
    uTarget: { value: new THREE.Vector2(1, 1) },
    uPrevious: { value: new THREE.Matrix4() },
    uScale: { value: new THREE.Vector3(1, 1, 1) },
    uOffset: { value: new THREE.Vector3() },
  };
  private readonly tileUniforms = { tMap: { value: null as THREE.Texture | null }, uStep: { value: new THREE.Vector2(1, 0) }, uCount: { value: 8 } };
  private readonly cameraMaterial = quadMaterial(CAMERA_FRAGMENT, { ...this.shared, uReproject: this.reproject });
  private readonly tileMaterial = quadMaterial(TILE_FRAGMENT, this.tileUniforms);
  private readonly neighbourMaterial = quadMaterial(NEIGHBOUR_FRAGMENT, { tMap: { value: this.tiles.texture } });
  private readonly moverMaterial = new THREE.ShaderMaterial({
    vertexShader: MOVER_VERTEX,
    fragmentShader: MOVER_FRAGMENT,
    uniforms: this.moverUniforms,
    side: THREE.DoubleSide,
    depthTest: false,
    depthWrite: false,
  });
  private readonly quad = new FullScreenQuad(this.cameraMaterial);
  private readonly proxies = new THREE.Scene();
  private readonly movers: Mover[] = [];
  private readonly spins: Spin[] = [];
  private readonly viewProjection = new THREE.Matrix4();
  private readonly previousViewProjection = new THREE.Matrix4();
  private readonly position = new THREE.Vector3();
  private readonly previousPosition = new THREE.Vector3();
  private readonly quaternion = new THREE.Quaternion();
  private readonly previousQuaternion = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly euler = new THREE.Euler();
  private history = false;
  private width = 1;
  private height = 1;

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly source: THREE.WebGLRenderTarget,
    public profile: MotionProfile,
  ) {
    super();
    this.needsSwap = false;
    this.enabled = false;
    this.proxies.matrixWorldAutoUpdate = false;
  }

  setProfile(profile: MotionProfile): void {
    if (profile === this.profile) return;
    this.profile = profile;
    this.setSize(this.width, this.height);
  }

  setSize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    const sizes = motionSizes(width, height, this.profile);
    this.velocity.setSize(sizes.width, sizes.height);
    this.tileRows.setSize(sizes.columns, sizes.height);
    this.tiles.setSize(sizes.columns, sizes.rows);
    this.neighbours.setSize(sizes.columns, sizes.rows);
    this.shared.uSize.value.set(width, height);
    this.moverUniforms.uTarget.value.set(sizes.width, sizes.height);
    this.tileUniforms.uCount.value = sizes.texels;
    this.cut();
  }

  /** Forgets the last frame: nothing streaks on the next one. */
  cut(): void {
    this.history = false;
  }

  /** The rigid parts that move on their own; called whenever the car's model changes. */
  setMovers(root: THREE.Object3D, wheels: readonly MovingWheel[] = []): void {
    this.proxies.clear();
    this.movers.length = 0;
    this.spins.length = 0;
    this.cut();
    const spinOf = new Map<THREE.Object3D, Spin>();
    for (const wheel of wheels) {
      const spin: Spin = { wheel, node: new THREE.Matrix4(), turned: 0, before: new THREE.Matrix4(), inverse: new THREE.Matrix4() };
      this.spins.push(spin);
      wheel.rotor.traverse((o) => spinOf.set(o, spin));
    }
    root.traverse((o) => {
      if (!(o instanceof THREE.Mesh) || o instanceof THREE.SkinnedMesh || o instanceof THREE.InstancedMesh) return;
      // glass and soft shadows write no depth of their own
      const materials = Array.isArray(o.material) ? o.material : [o.material];
      if (!materials.every((m) => m instanceof THREE.MeshStandardMaterial && !m.transparent)) return;
      const proxy = new THREE.Mesh(o.geometry, this.moverMaterial);
      proxy.matrixAutoUpdate = false;
      proxy.matrixWorldAutoUpdate = false;
      proxy.frustumCulled = false;
      const mover: Mover = { source: o, proxy, spin: spinOf.get(o) ?? null, previous: new THREE.Matrix4() };
      proxy.onBeforeRender = () => this.aimMover(mover);
      this.movers.push(mover);
      this.proxies.add(proxy);
    });
  }

  /** Takes this frame's camera; false when there is nothing to compare it with. */
  prepare(dt: number): boolean {
    const camera = this.camera;
    camera.updateMatrixWorld();
    camera.matrixWorld.decompose(this.position, this.quaternion, this.scale);
    this.viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const usable = this.history && historyUsable(dt, this.position.distanceTo(this.previousPosition), this.quaternion.angleTo(this.previousQuaternion));
    if (!usable) return false;
    const shutter = shutterScale(dt);
    this.shared.uShutter.value = shutter;
    this.shared.uCap.value = this.profile.cap;
    this.shared.uClip.value.set(camera.near, camera.far);
    // from this frame's clip space straight to the last one's, keeping precision far from the origin
    this.reproject.value.copy(this.viewProjection).invert().premultiply(this.previousViewProjection);
    for (let i = 0; i < this.spins.length; i++) this.rewind(this.spins[i], shutter);
    return true;
  }

  /** Keeps this frame as the one to compare the next with. */
  commit(dt: number): void {
    this.previousViewProjection.copy(this.viewProjection);
    this.previousPosition.copy(this.position);
    this.previousQuaternion.copy(this.quaternion);
    for (let i = 0; i < this.movers.length; i++) this.movers[i].previous.copy(this.movers[i].source.matrixWorld);
    for (let i = 0; i < this.spins.length; i++) {
      const spin = this.spins[i];
      spin.node.copy(spin.wheel.node.matrixWorld);
      spin.turned = (spin.wheel.rotor.userData.turned as number | undefined) ?? 0;
    }
    this.history = dt > 0;
  }

  /** The hub where it was, with the rotor wound back by the turn the shutter can show. */
  private rewind(spin: Spin, shutter: number): void {
    const { rotor } = spin.wheel;
    const sweep = wheelSweep(((rotor.userData.turned as number | undefined) ?? 0) - spin.turned, shutter);
    // the rotor's angle runs the other way to the distance turned
    this.euler.copy(rotor.rotation);
    this.euler.z += sweep;
    this.turn.setFromEuler(this.euler);
    spin.before.compose(rotor.position, this.turn, rotor.scale).premultiply(spin.node);
    spin.inverse.copy(rotor.matrixWorld).invert();
  }

  private aimMover({ source, spin, previous }: Mover): void {
    const u = this.moverUniforms;
    if (spin) u.uPrevious.value.copy(spin.inverse).multiply(source.matrixWorld).premultiply(spin.before);
    else u.uPrevious.value.copy(previous);
    u.uPrevious.value.premultiply(this.previousViewProjection);
    const decode = source.geometry.userData.meshDecode as { scale: number[]; offset: number[] } | undefined;
    if (decode) {
      u.uScale.value.fromArray(decode.scale);
      u.uOffset.value.fromArray(decode.offset);
    } else {
      u.uScale.value.set(1, 1, 1);
      u.uOffset.value.set(0, 0, 0);
    }
    this.moverMaterial.uniformsNeedUpdate = true;
  }

  render(renderer: THREE.WebGLRenderer): void {
    this.shared.tDepth.value = this.source.depthTexture;
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(this.velocity);
    this.draw(renderer, this.cameraMaterial);
    for (let i = 0; i < this.movers.length; i++) {
      const { source, proxy } = this.movers[i];
      proxy.matrixWorld.copy(source.matrixWorld);
      let shown = true;
      for (let o: THREE.Object3D | null = source; o; o = o.parent) shown &&= o.visible;
      proxy.visible = shown;
    }
    if (this.movers.length) renderer.render(this.proxies, this.camera);
    const { tMap, uStep } = this.tileUniforms;
    tMap.value = this.velocity.texture;
    uStep.value.set(1, 0);
    renderer.setRenderTarget(this.tileRows);
    this.draw(renderer, this.tileMaterial);
    tMap.value = this.tileRows.texture;
    uStep.value.set(0, 1);
    renderer.setRenderTarget(this.tiles);
    this.draw(renderer, this.tileMaterial);
    renderer.setRenderTarget(this.neighbours);
    this.draw(renderer, this.neighbourMaterial);
    renderer.autoClear = autoClear;
  }

  private draw(renderer: THREE.WebGLRenderer, material: THREE.ShaderMaterial): void {
    this.quad.material = material;
    this.quad.render(renderer);
  }

  /** Links every program ahead of the first frame that draws it. */
  compile(renderer: THREE.WebGLRenderer): Promise<unknown>[] {
    const previous = renderer.getRenderTarget();
    const group = new THREE.Group();
    const plane = new THREE.PlaneGeometry(2, 2);
    for (const material of [this.cameraMaterial, this.tileMaterial, this.neighbourMaterial, this.moverMaterial]) group.add(new THREE.Mesh(plane, material));
    try {
      renderer.setRenderTarget(this.velocity);
      return [renderer.compileAsync(group, this.camera)];
    } finally {
      renderer.setRenderTarget(previous);
      plane.dispose();
    }
  }

  /** Out of use: gives the buffers and the car's parts back; the programs stay linked for next time. */
  release(): void {
    this.enabled = false;
    this.cut();
    this.proxies.clear();
    this.movers.length = 0;
    this.spins.length = 0;
    for (const t of [this.velocity, this.tileRows, this.tiles, this.neighbours]) t.dispose();
  }

  dispose(): void {
    this.release();
    for (const m of [this.cameraMaterial, this.tileMaterial, this.neighbourMaterial, this.moverMaterial]) m.dispose();
    this.quad.dispose();
  }
}
