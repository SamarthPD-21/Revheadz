import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import type { Pass } from "three/examples/jsm/postprocessing/Pass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { compileInSceneTarget, dropPostDepth, pinSceneTarget, sceneSampleCount, setSceneSamples } from "./composerTargets";
import { BLOOM_SIGNAL, EmissiveBloom } from "./emissiveBloom";
import { primeOutput, speedBlurOutputPass } from "./speedBlur";
import { bloomLevels } from "../../lib/cruise/bloom";
import { fusedStrength, type Grade } from "../../lib/cruise/colorGrade";
import type { QualityFeatures } from "../../lib/cruise/graphicsQuality";

/** How strongly the glow is laid over the frame, for a strength of 1. */
const GLOW_GAIN = 4;

/** Stands in for the passes' fullscreen triangle while their programs compile; never drawn. */
const QUAD = new THREE.PlaneGeometry(2, 2);

/** Runs before the scene is drawn, for anything the scene's materials sample (reflections). */
export type Capture = (renderer: THREE.WebGLRenderer, dt: number) => void;

/** Calls `compile` once for every form of the scene it may soon be drawn in, then puts it back. */
export type Variants = (compile: () => void) => void;

export interface PipelineFrame {
  /** Samples of the scene target; 0 where the hardware cannot multisample it. */
  samples: number;
  width: number;
  height: number;
  glow: boolean;
  blur: number;
  scattering: boolean;
}

/** Straight to the antialiased canvas unless an effect needs the composer and it can keep the edges smooth. */
export function selectPipeline({ samples, width, height, glow, blur, scattering }: PipelineFrame): "direct" | "composer" {
  return samples > 0 && width > 0 && height > 0 && (glow || blur > 0 || scattering) ? "composer" : "direct";
}

/**
 * The HDR frame: the scene into a multisampled linear half-float target, then scattering, then
 * glow, then one fused pass that adds the glow and does speed blur, tone mapping and colour output.
 * Only the scene is ever drawn into the multisampled target.
 */
export class PostPipeline {
  readonly composer: EffectComposer;
  readonly bloom = new EmissiveBloom();
  /** For shaders compiled after the warm-up; the scene supplies the states it can switch between. */
  variants: Variants = (compile) => compile();
  private readonly output = speedBlurOutputPass();
  private readonly captures: Capture[] = [];
  private readonly scattering: Pass[] = [];
  private readonly buffer = new THREE.Vector2();
  private readonly frame: PipelineFrame;
  /** The atmosphere's resolved grade, read at each frame. */
  grade: Grade | null = null;
  private gradeAllowed = false;
  private glowAllowed = true;
  private blurAllowed = false;
  private width = 0;
  private height = 0;
  private pixelRatio = 0;
  /** Second single-sampled buffer, for scattering passes to ping-pong with. */
  private spare: THREE.WebGLRenderTarget | null = null;
  /** The warm-up left the scene target's programs out, as nothing then allowed the composer. */
  private unwarmed = false;
  private composed = false;
  private linking = false;
  private disposed = false;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly scene: THREE.Scene,
    private readonly camera: THREE.Camera,
    readonly samples = sceneSampleCount(renderer.getContext() as WebGL2RenderingContext),
  ) {
    this.frame = { samples, width: 0, height: 0, glow: false, blur: 0, scattering: false };
    if (!samples) console.warn("No multisampled HDR target on this device: drawing straight to the canvas, without glow or speed blur.");
    const target = new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      colorSpace: THREE.LinearSRGBColorSpace,
      depthBuffer: true,
      stencilBuffer: false,
      // nothing samples the scene's depth, so resolving it would be a wasted copy
      resolveDepthBuffer: false,
    });
    this.composer = new EffectComposer(renderer, target);
    // sizes are handed over in drawing-buffer pixels
    this.composer.setPixelRatio(1);
    setSceneSamples(this.composer, samples);
    this.composer.addPass(new RenderPass(scene, camera));
    dropPostDepth(this.composer);
    this.composer.addPass(this.bloom);
    this.output.uniforms.tBloom.value = this.bloom.texture;
    this.composer.addPass(this.output);
  }

  /** What the settings allow; speed blur counts as camera movement, so it goes with the shake. */
  configure({ bloom, bloomTier, motionBlur, shake, colorGrade }: { bloom: boolean; bloomTier?: QualityFeatures["bloom"]; motionBlur?: boolean; shake?: boolean; colorGrade?: QualityFeatures["colorGrade"] }): void {
    this.gradeAllowed = colorGrade === "fused";
    this.glowAllowed = bloom;
    this.bloom.levels = bloomLevels(bloomTier);
    this.blurAllowed = (motionBlur ?? false) && (shake ?? true);
    if (this.unwarmed && this.composes()) void this.link();
  }

  /** Canvas and targets, only as far as their dimensions really change. */
  resize(width: number, height: number, pixelRatio: number): void {
    if (pixelRatio !== this.pixelRatio) this.renderer.setPixelRatio((this.pixelRatio = pixelRatio));
    if (width !== this.width || height !== this.height) this.renderer.setSize((this.width = width), (this.height = height), false);
    const { x, y } = this.renderer.getDrawingBufferSize(this.buffer);
    const target = this.composer.renderTarget2;
    if (x > 0 && y > 0 && (x !== target.width || y !== target.height)) {
      this.composer.setSize(x, y);
      this.spare?.setSize(x, y);
    }
  }

  addCapture(capture: Capture): void {
    this.captures.push(capture);
  }

  /** Light scattered in the air goes over the scene and under the glow, in the order added. */
  addScattering(pass: Pass): void {
    if (!this.spare) this.keepSceneTargetOut();
    this.scattering.push(pass);
    this.composer.insertPass(pass, this.composer.passes.indexOf(this.bloom));
    if (this.unwarmed) void this.link();
  }

  /**
   * Compiles the scene's shaders for the canvas and, where an effect is allowed, for the composer's
   * target, so no time of day meets a new program. With `draw`, runs `prepare` and then one frame
   * the way the settings draw it, with every allowed pass on.
   */
  async warm(draw: boolean, prepare: () => void): Promise<void> {
    await this.renderer.compileAsync(this.scene, this.camera);
    const composed = this.composes();
    this.unwarmed = !composed && this.samples > 0;
    if (composed) await compileInSceneTarget(this.renderer, this.composer, this.scene, this.camera);
    if (!draw) {
      // a drawn warm-up links the passes by drawing them
      if (composed) await this.compilePasses();
      return;
    }
    prepare();
    if (!composed) {
      this.renderer.render(this.scene, this.camera);
      return;
    }
    this.bloom.enabled = this.glowAllowed;
    this.output.uniforms.glow.value = this.glowAllowed ? this.glowAmount() : 0;
    this.output.uniforms.amount.value = 0;
    pinSceneTarget(this.composer);
    this.composer.render(0);
  }

  render(dt: number, blur: number): void {
    for (let i = 0; i < this.captures.length; i++) this.captures[i](this.renderer, dt);
    const amount = this.blurAllowed ? blur : 0;
    const glow = this.glowAllowed && this.bloom.strength > 0.02;
    this.output.uniforms.amount.value = amount;
    this.bloom.enabled = glow;
    this.output.uniforms.glow.value = glow ? this.glowAmount() : 0;
    this.shareGrade(glow);
    let scattering = false;
    for (let i = 0; i < this.scattering.length; i++) scattering ||= this.scattering[i].enabled;
    const frame = this.frame;
    frame.width = this.buffer.x;
    frame.height = this.buffer.y;
    frame.glow = glow;
    frame.blur = amount;
    frame.scattering = scattering;
    this.composed = !this.linking && selectPipeline(frame) === "composer";
    if (this.composed) {
      pinSceneTarget(this.composer);
      BLOOM_SIGNAL.value = glow ? 1 : 0;
      this.composer.render(dt);
      BLOOM_SIGNAL.value = 0;
    } else this.renderer.render(this.scene, this.camera);
  }

  /** Tied to the glow, so that speed blur taking a frame into the composer never changes its colour. */
  private shareGrade(glow: boolean): void {
    const { uGrade, uGradeShadow, uGradeHighlight } = this.output.uniforms;
    const grade = this.grade;
    if (!grade || !this.gradeAllowed || !glow) {
      uGrade.value.z = 0;
      return;
    }
    uGrade.value.set(grade.contrast, grade.saturation, fusedStrength(this.bloom.strength));
    uGradeShadow.value.set(grade.shadow.r, grade.shadow.g, grade.shadow.b);
    uGradeHighlight.value.set(grade.highlight.r, grade.highlight.g, grade.highlight.b);
  }

  private glowAmount(): number {
    return this.bloom.strength * this.bloom.gain * GLOW_GAIN;
  }

  /** The samples and passes of the last frame drawn; allocates, call only when reporting. */
  lastFrame() {
    const composer = this.composed;
    const gl = this.renderer.getContext();
    return {
      msaaSamples: composer ? this.composer.renderTarget2.samples : (gl.getParameter(gl.SAMPLES) as number),
      effects: {
        composer,
        bloom: composer && this.frame.glow,
        motionBlur: composer && this.frame.blur > 0,
        scattering: composer && this.frame.scattering,
      },
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const pass of this.composer.passes) pass.dispose();
    this.composer.dispose();
    this.spare?.dispose();
  }

  private composes(): boolean {
    return this.samples > 0 && (this.glowAllowed || this.blurAllowed || this.scattering.length > 0);
  }

  /** An effect switched on after the warm-up: stay on the canvas until everything it draws with is ready. */
  private async link(): Promise<void> {
    this.unwarmed = false;
    this.linking = true;
    try {
      const compiles: Promise<void>[] = [];
      this.variants(() => compiles.push(compileInSceneTarget(this.renderer, this.composer, this.scene, this.camera)));
      compiles.push(this.compilePasses());
      await Promise.all(compiles);
      // canvas frames drawn meanwhile repoint the materials, so compileAsync alone can resolve early
      while (!this.disposed && !((this.renderer.info.programs ?? []) as unknown as { isReady(): boolean }[]).every((program) => program.isReady())) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    } catch {
      /* the first composed frame compiles them instead */
    } finally {
      this.linking = false;
    }
  }

  /** The glow chain's and the output's own programs, without drawing anything. */
  private async compilePasses(): Promise<void> {
    const renderer = this.renderer;
    const previous = renderer.getRenderTarget();
    const { bloom, output } = this;
    const glow = new THREE.Group();
    for (const material of bloom.materials) glow.add(new THREE.Mesh(QUAD, material));
    primeOutput(renderer, output, this.composer);
    const pending: Promise<unknown>[] = [];
    try {
      renderer.setRenderTarget(bloom.targets[0]);
      pending.push(renderer.compileAsync(glow, this.camera));
      renderer.setRenderTarget(null);
      pending.push(renderer.compileAsync(new THREE.Mesh(QUAD, output.material), this.camera));
    } finally {
      renderer.setRenderTarget(previous);
    }
    await Promise.all(pending);
  }

  /** A swap must never offer the multisampled scene target as the next pass's destination. */
  private keepSceneTargetOut(): void {
    const composer = this.composer;
    const spare = (this.spare = composer.renderTarget1.clone());
    const swap = composer.swapBuffers.bind(composer);
    composer.swapBuffers = () => {
      swap();
      if (composer.writeBuffer === composer.renderTarget2) composer.writeBuffer = spare;
    };
  }
}
