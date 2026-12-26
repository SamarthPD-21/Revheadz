import * as THREE from "three";
import { FullScreenQuad, Pass } from "three/examples/jsm/postprocessing/Pass.js";
import { BLOOM_CAP, BLOOM_FLOOR, BLOOM_KNEE, BLOOM_LEVELS_MAX, BLOOM_THRESHOLD, bloomSize } from "../../lib/cruise/bloom";

/**
 * 1 only while the scene is being drawn for a glowing frame. Otherwise every source writes an
 * alpha of 1, so frames drawn straight to the canvas stay solid.
 */
export const BLOOM_SIGNAL = { value: 0 };

const marked = new WeakSet<THREE.Material>();

/** Makes an opaque built-in material a glow source. Transparent ones keep their alpha for blending. */
export function emissiveSignal(material: THREE.Material, weight = 1): void {
  if (marked.has(material)) return;
  marked.add(material);
  const compile = material.onBeforeCompile;
  const key = material.customProgramCacheKey();
  material.customProgramCacheKey = () => `${key}:bloom:${weight}`;
  material.onBeforeCompile = (shader, renderer) => {
    compile.call(material, shader, renderer);
    shader.uniforms.uBloomSignal = BLOOM_SIGNAL;
    shader.fragmentShader = "uniform float uBloomSignal;\n" + shader.fragmentShader.replace("#include <opaque_fragment>", `#include <opaque_fragment>
      #ifdef OPAQUE
        gl_FragColor.a = 1.0 - ${weight.toFixed(3)} * uBloomSignal;
      #endif`);
  };
  material.needsUpdate = true;
}

/** An additive glow drawn over the scene: the same colour, with whatever was under it still marked. */
export function preserveSignal<T extends THREE.Material>(material: T): T {
  material.blending = THREE.CustomBlending;
  material.blendSrc = THREE.SrcAlphaFactor;
  material.blendDst = THREE.OneFactor;
  material.blendSrcAlpha = THREE.ZeroFactor;
  material.blendDstAlpha = THREE.OneFactor;
  return material;
}

/**
 * An additive light that is itself a source: its fragment alpha, times `weight`, is taken off the
 * scene's alpha. The factor is blend state, so switching it needs no second program.
 */
export function emitAdditive<T extends THREE.Material>(material: T, weight = 1): T {
  preserveSignal(material);
  material.blendEquation = THREE.AddEquation;
  material.blendEquationAlpha = THREE.ReverseSubtractEquation;
  material.blendSrcAlpha = THREE.ConstantAlphaFactor;
  Object.defineProperty(material, "blendAlpha", { configurable: true, enumerable: true, get: () => BLOOM_SIGNAL.value * weight, set: () => {} });
  return material;
}

const VERTEX = "varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }";

// four texels of the full frame, each thresholded before they are averaged, so a small lamp is not lost
const EXTRACT = `
  uniform sampler2D tSource;
  uniform vec2 texel;
  varying vec2 vUv;
  vec3 source(vec2 offset) {
    vec4 c = texture2D(tSource, vUv + offset * texel);
    // a broken pixel (not a number, or past half-float range) must not get into the filters
    if (!all(lessThan(abs(c), vec4(65000.0)))) return vec3(0.0);
    float weight = clamp(1.0 - c.a, 0.0, 1.0);
    float peak = max(c.r, max(c.g, c.b));
    if (weight < ${BLOOM_FLOOR.toFixed(4)} || peak <= 0.0) return vec3(0.0);
    float capped = min(peak, ${BLOOM_CAP.toFixed(1)});
    float soft = clamp(capped - ${(BLOOM_THRESHOLD - BLOOM_KNEE).toFixed(3)}, 0.0, ${(2 * BLOOM_KNEE).toFixed(3)});
    float bright = max(soft * soft / ${(4 * BLOOM_KNEE).toFixed(3)}, capped - ${BLOOM_THRESHOLD.toFixed(3)});
    return max(c.rgb, 0.0) * (weight * bright / peak);
  }
  void main() {
    gl_FragColor = vec4(0.25 * (source(vec2(-0.5, -0.5)) + source(vec2(0.5, -0.5)) + source(vec2(-0.5, 0.5)) + source(vec2(0.5, 0.5))), 1.0);
  }`;

const DOWN = `
  uniform sampler2D tSource;
  uniform vec2 texel;
  varying vec2 vUv;
  void main() {
    vec3 sum = texture2D(tSource, vUv).rgb * 4.0;
    sum += texture2D(tSource, vUv + vec2(-texel.x, -texel.y)).rgb;
    sum += texture2D(tSource, vUv + vec2(texel.x, -texel.y)).rgb;
    sum += texture2D(tSource, vUv + vec2(-texel.x, texel.y)).rgb;
    sum += texture2D(tSource, vUv + vec2(texel.x, texel.y)).rgb;
    gl_FragColor = vec4(sum / 8.0, 1.0);
  }`;

const UP = `
  uniform sampler2D tSource;
  uniform vec2 texel;
  uniform float spread;
  varying vec2 vUv;
  void main() {
    vec2 h = texel * 0.5;
    vec3 sum = texture2D(tSource, vUv + vec2(-h.x * 2.0, 0.0)).rgb;
    sum += texture2D(tSource, vUv + vec2(h.x * 2.0, 0.0)).rgb;
    sum += texture2D(tSource, vUv + vec2(0.0, -h.y * 2.0)).rgb;
    sum += texture2D(tSource, vUv + vec2(0.0, h.y * 2.0)).rgb;
    sum += texture2D(tSource, vUv + vec2(-h.x, h.y)).rgb * 2.0;
    sum += texture2D(tSource, vUv + vec2(h.x, h.y)).rgb * 2.0;
    sum += texture2D(tSource, vUv + vec2(h.x, -h.y)).rgb * 2.0;
    sum += texture2D(tSource, vUv + vec2(-h.x, -h.y)).rgb * 2.0;
    gl_FragColor = vec4(sum / 12.0 * spread, 1.0);
  }`;

/** How much of each wider level is carried into the one below: under 1 keeps the halo tight. */
const SPREAD = 0.65;

function filter(fragmentShader: string, additive = false): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { tSource: { value: null }, texel: { value: new THREE.Vector2() }, spread: { value: SPREAD } },
    vertexShader: VERTEX,
    fragmentShader,
    depthTest: false,
    depthWrite: false,
    blending: additive ? THREE.AdditiveBlending : THREE.NoBlending,
    transparent: additive,
  });
}

/**
 * Glow from the marked sources of the HDR frame: thresholded at half resolution, filtered down a
 * pyramid and added back up it, and left in `texture` for the output pass. The frame it reads is
 * not written to.
 */
export class EmissiveBloom extends Pass {
  strength = 0.35;
  /** Pyramid levels in use, 3..5; every target exists whatever this says. */
  levels = 3;
  readonly targets: readonly THREE.WebGLRenderTarget[];
  private readonly extract = filter(EXTRACT);
  private readonly down = filter(DOWN);
  private readonly up = filter(UP, true);
  private readonly quad = new FullScreenQuad();

  constructor() {
    super();
    this.needsSwap = false;
    this.targets = Array.from({ length: BLOOM_LEVELS_MAX }, () => new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false }));
  }

  get texture(): THREE.Texture {
    return this.targets[0].texture;
  }

  /** For compiling ahead. */
  get materials(): THREE.ShaderMaterial[] {
    return [this.extract, this.down, this.up];
  }

  /** Keeps a flat glow as bright however many levels add to it. */
  get gain(): number {
    return (1 - SPREAD) / (1 - SPREAD ** this.levels);
  }

  override setSize(width: number, height: number): void {
    for (let i = 0; i < this.targets.length; i++) this.targets[i].setSize(bloomSize(width, i), bloomSize(height, i));
  }

  override render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget): void {
    const autoClear = renderer.autoClear;
    // every draw covers its target, and the way up adds to what is there
    renderer.autoClear = false;
    const targets = this.targets;
    this.draw(renderer, this.extract, read, targets[0]);
    for (let i = 1; i < this.levels; i++) this.draw(renderer, this.down, targets[i - 1], targets[i]);
    for (let i = this.levels - 1; i > 0; i--) this.draw(renderer, this.up, targets[i], targets[i - 1]);
    renderer.autoClear = autoClear;
  }

  override dispose(): void {
    for (const target of this.targets) target.dispose();
    for (const material of this.materials) material.dispose();
    this.quad.dispose();
  }

  private draw(renderer: THREE.WebGLRenderer, material: THREE.ShaderMaterial, source: THREE.WebGLRenderTarget, target: THREE.WebGLRenderTarget): void {
    material.uniforms.tSource.value = source.texture;
    (material.uniforms.texel.value as THREE.Vector2).set(1 / source.width, 1 / source.height);
    this.quad.material = material;
    renderer.setRenderTarget(target);
    this.quad.render(renderer);
  }
}
