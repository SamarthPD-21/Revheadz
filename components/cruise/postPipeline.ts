import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import type { Pass } from "three/examples/jsm/postprocessing/Pass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { compileInSceneTarget, depthResolveSupported, dropPostDepth, pinSceneTarget, sceneSampleCount, setSceneDepth, setSceneSamples } from "./composerTargets";
import { ScatterInputs, VolumetricPass } from "./volumetricPass";
import { FlareOverlay, type Flare } from "./flareOverlay";
import { DepthConsumers, type DepthConsumer } from "../../lib/cruise/depthConsumers";
import { fogMode } from "../../lib/cruise/heightFog";
import { BLOOM_SIGNAL, EmissiveBloom } from "./emissiveBloom";
import { primeOutput, speedBlurOutputPass } from "./speedBlur";
import { MOTION_PROFILES, type MotionProfile } from "../../lib/cruise/motionVectors";
import { VelocityPass, type MovingWheel } from "./velocityPass";
import { bloomLevels }from "../../lib/cruise/bloom";
import { fusedStrength, type Grade } from "../../lib/cruise/colorGrade";
import type { QualityFeatures } from "../../lib/cruise/graphicsQuality";
import type { GraphicsDiagnostics } from "../../lib/cruise/graphicsDiagnostics";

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
  /** A sun flare that has to be drawn against the scene's depth. */
  flare?: boolean;
  grading?: boolean;
}

/** Straight to the antialiased canvas unless an effect needs the composer and it can keep the edges smooth. */
export function selectPipeline({ samples, width, height, glow, blur, scattering, flare, grading }: PipelineFrame): "direct" | "composer" {
  return samples > 0 && width > 0 && height > 0 && (glow || blur > 0 || scattering || flare || grading) ? "composer" : "direct";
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
  /** The sun and lamp that light the air, written by the scene before each frame. */
  readonly air = new ScatterInputs();
  /** The sun's flare in the scene, drawn over composed frames that have the scene's depth. */
  flare: Flare | null = null;
  private readonly flareOverlay = new FlareOverlay();
  /** Built the first time the settings ask for it, on a device that can resolve the scene's depth. */
  private volumetric: VolumetricPass | null = null;
  private depthResolves: boolean | null = null;
  /** Everything that reads the scene's resolved depth claims it here. */
  private readonly depth = new DepthConsumers();
  private warmed = false;
  private gradeAllowed = false;
  private glowAllowed = true;
  private blurAllowed = false;
  /** In use while motion blur is on and the device can resolve depth; otherwise the radial blur stands in. */
  private velocity: VelocityPass | null = null;
  /** Built on first use and then kept, holding no buffers while out of use. */
  private motionPass: VelocityPass | null = null;
  private moverRoot: THREE.Object3D | null = null;
  private moverWheels: readonly MovingWheel[] = [];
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
  private toneMapping: THREE.ToneMapping = THREE.NeutralToneMapping;
  /** Optional fixed-size pass timing counters, active only on the debug/profiling path. */
  diagnostics: GraphicsDiagnostics | null = null;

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
      // depth is only copied out on the frames that scatter light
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
    const output = this.output;
    const drawOutput = output.render.bind(output);
    output.render = (renderer, writeBuffer, readBuffer, deltaTime, maskActive) => {
      renderer.toneMapping = this.toneMapping;
      drawOutput(renderer, writeBuffer, readBuffer, deltaTime, maskActive);
    };
    this.composer.addPass(this.output);
  }

  /** What the settings allow. */
  configure({ bloom, bloomTier, motionBlur, tier, colorGrade, volumetrics, toneMapping }: { toneMapping?: "neutral" | "aces"; bloom: boolean; bloomTier?: QualityFeatures["bloom"]; motionBlur?: boolean; shake?: boolean; tier?: "low" | "medium" | "high" | "ultra";colorGrade?: QualityFeatures["colorGrade"]; volumetrics?: QualityFeatures["volumetrics"] }): void {
    // Direct draws and the output pass share one operator; the scene render is forced linear in composed mode.
    this.toneMapping = toneMapping === "aces" ? THREE.ACESFilmicToneMapping : THREE.NeutralToneMapping;
    this.renderer.toneMapping = this.toneMapping;
    this.gradeAllowed = colorGrade === "fused";
    this.glowAllowed = bloom;
    this.bloom.levels = bloomLevels(bloomTier);
    this.blurAllowed = motionBlur ?? false;
    this.setMotion(this.blurAllowed ? MOTION_PROFILES[tier === "ultra" ? "ultra" : "high"] : null);
    this.setVolumetrics(volumetrics ?? "off");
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
      this.output.uniforms.uTexel.value.set(1 / x, 1 / y);
    }
  }

  /** The rigid parts that blur by their own movement: the car's body and wheels. */
  setMovers(root: THREE.Object3D, wheels: readonly MovingWheel[]): void {
    this.moverRoot = root;
    this.moverWheels = wheels;
    this.velocity?.setMovers(root, wheels);
  }

  /** A camera cut, reset or pause: the next frame has nothing to streak from. */
  cut(): void {
    this.velocity?.cut();
  }

  /** Builds, resizes or releases the velocity buffers to match the settings. */
  private setMotion(profile: MotionProfile | null): void {
    const granted = this.claimDepth("velocity", profile !== null);
    if (!profile || !granted) {
      if (!this.velocity) return;
      this.composer.passes.splice(this.composer.passes.indexOf(this.velocity), 1);
      this.velocity.release();
      this.velocity = null;
      const { uMotion, tVelocity, tNeighbor } = this.output.uniforms;
      uMotion.value = 0;
      tVelocity.value = tNeighbor.value = null;
      return;
    }
    this.output.uniforms.uSamples.value = profile.samples;
    if (this.velocity) return this.velocity.setProfile(profile);
    const pass = (this.motionPass ??= new VelocityPass(this.camera as THREE.PerspectiveCamera, this.composer.renderTarget2, profile));
    this.velocity = pass;
    pass.setProfile(profile);
    this.composer.insertPass(pass, this.composer.passes.indexOf(this.bloom));
    const { width, height } = this.composer.renderTarget2;
    pass.setSize(width, height);
    this.output.uniforms.uTexel.value.set(1 / width, 1 / height);
    if (this.moverRoot) pass.setMovers(this.moverRoot, this.moverWheels);
    this.output.uniforms.tVelocity.value = pass.velocity.texture;
    this.output.uniforms.tNeighbor.value = pass.neighbours.texture;
    // switched on mid-drive: link ahead of the first frame that needs it
    if (this.warmed && !this.unwarmed) void Promise.all(pass.compile(this.renderer)).catch(() => {});
  }

  /**
   * Gives or takes back one effect's claim on the scene's depth. False where the device cannot
   * resolve it; the depth texture goes once nobody holds a claim.
   */
  claimDepth(consumer: DepthConsumer, on: boolean): boolean {
    if (on) this.depthResolves ??= depthResolveSupported(this.renderer, this.samples);
    const granted = on && this.depthResolves === true;
    if (granted) this.depth.claim(consumer);
    else this.depth.release(consumer);
    setSceneDepth(this.composer, this.depth.held);
    return granted;
  }

  /** Whether low mist is raymarched over composed frames, rather than left to the analytic fog. */
  get marches(): boolean {
    return !this.linking && (this.volumetric?.quality ?? "off") !== "off";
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
    this.warmed = true;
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
    // one velocity frame as well, with no history, so its programs are linked
    const velocity = this.velocity;
    if (velocity) {
      this.output.uniforms.uMotion.value = 0;
      velocity.prepare(0);
      velocity.enabled = true;
    }
    // the scattering draws once too, with nothing to add, so its program and depth copy are ready
    const volumetric = this.volumetric;
    if (volumetric) {
      volumetric.warming = true;
      // switches the pass on for this one frame, whatever the weather
      volumetric.prepare();
    }
    this.prepareScattering(true);
    pinSceneTarget(this.composer);
    const toneMapping = this.toneMapping;
    this.renderer.toneMapping = THREE.NoToneMapping;
    try {
      this.composer.render(0);
    } finally {
      this.renderer.toneMapping = toneMapping;
      if (volumetric) volumetric.warming = false;
      if (velocity) velocity.enabled = false;
    }
  }

  render(dt: number, blur: number): void {
    const diagnostics = this.diagnostics?.enabled ? this.diagnostics : null;
    let captureAt = diagnostics ? performance.now() : 0;
    for (let i = 0; i < this.captures.length; i++) this.captures[i](this.renderer, dt);
    if (diagnostics) diagnostics.pass("captures", performance.now() - captureAt);
    const velocity = this.velocity;
    const moving = velocity !== null && !this.linking && velocity.prepare(dt);
    // the radial blur only stands in where there is no velocity to be had
    const amount = this.blurAllowed && !velocity ? blur : 0;
    const glow = this.glowAllowed && this.bloom.strength > 0.02;
    this.output.uniforms.amount.value = amount;
    this.bloom.enabled = glow;
    this.output.uniforms.glow.value = glow ? this.glowAmount() : 0;
    this.shareGrade();
    const volumetric = this.volumetric;
    volumetric?.prepare();
    let scattering = volumetric?.enabled ?? false;
    for (let i = 0; i < this.scattering.length; i++) scattering ||= this.scattering[i].enabled;
    const frame = this.frame;
    frame.width = this.buffer.x;
    frame.height = this.buffer.y;
    frame.glow = glow;
    frame.blur = moving ? 1 : amount;
    frame.scattering = scattering;
    // wherever the scene's depth can be had, the overlay owns the flare, light to scatter or not
    const owned = volumetric && volumetric.quality !== "off" && this.flare?.lens.visible ? this.flare : null;
    frame.flare = owned !== null;
    frame.grading = this.output.uniforms.uGrade.value.z > 0;
    this.composed = !this.linking && selectPipeline(frame) === "composer";
    const flare = this.composed && owned && this.flareOverlay.aim(owned, this.camera) ? owned : null;
    if (velocity) velocity.enabled = this.composed && moving;
    this.output.uniforms.uMotion.value = velocity?.enabled ? 1 : 0;
    this.prepareScattering(this.composed, flare !== null);
    captureAt = diagnostics ? performance.now() : 0;
    if (this.composed) {
      pinSceneTarget(this.composer);
      BLOOM_SIGNAL.value = glow ? 1 : 0;
      if (flare) flare.lens.visible = false;
      const toneMapping = this.toneMapping;
      this.renderer.toneMapping = THREE.NoToneMapping;
      try {
        this.composer.render(dt);
      } finally {
        this.renderer.toneMapping = toneMapping;
        BLOOM_SIGNAL.value = 0;
      }
      if (flare) {
        flare.lens.visible = true;
        const depth = this.composer.renderTarget2.depthTexture!;
        this.flareOverlay.draw(this.renderer, flare, depth, this.buffer.x, this.buffer.y);
      }
      if (diagnostics) diagnostics.pass("composer", performance.now() - captureAt);
    } else {
      this.renderer.render(this.scene, this.camera);
      if (diagnostics) diagnostics.pass("scene", performance.now() - captureAt);
    }
    velocity?.commit(dt);
  }

  /** Copies the scene's depth out only for a frame that reads it, and lays any scattering over it. */
  private prepareScattering(composed: boolean, flare = false): void {
    const volumetric = this.volumetric;
    const active = composed && Boolean(volumetric?.active);
    this.depth.read("scattering", active);
    this.depth.read("flare", flare);
    this.depth.read("velocity", composed && Boolean(this.velocity?.enabled));
    this.composer.renderTarget2.resolveDepthBuffer = this.depth.resolves;
    const { scatter, tScatter, tDepth, uClip, uScatterSize, mist, tMist, uMistColor, uMistSunColor } = this.output.uniforms;
    scatter.value = active ? 1 : 0;
    mist.value = active && volumetric!.misty ? 1 : 0;
    if (!active) return;
    const { target } = volumetric!;
    tScatter.value = target.texture;
    tMist.value = target.textures[1];
    uMistColor.value.copy(this.air.mistColor);
    uMistSunColor.value.copy(this.air.mistSunColor);
    tDepth.value = this.composer.renderTarget2.depthTexture;
    const { near, far } = this.camera as THREE.PerspectiveCamera;
    uClip.value.set(near, far);
    uScatterSize.value.set(target.width, target.height);
  }

  private setVolumetrics(quality: QualityFeatures["volumetrics"]): void {
    const resolves = this.claimDepth("scattering", quality !== "off");
    // the flare overlay reads the same depth whenever the scattering may own it
    this.claimDepth("flare", resolves);
    if (fogMode(quality, resolves) === "analytic") {
      // the materials' own fog carries the mist then: nothing here reads depth or needs the composer
      if (!this.volumetric) return;
      this.volumetric.quality = "off";
      this.volumetric.enabled = this.volumetric.active = false;
      this.volumetric.target.dispose();
      const { tScatter, tMist, tDepth, scatter, mist } = this.output.uniforms;
      tScatter.value = tMist.value = tDepth.value = null;
      scatter.value = mist.value = 0;
      return;
    }
    const added = !this.volumetric;
    this.volumetric ??= new VolumetricPass(this.camera as THREE.PerspectiveCamera, this.composer.renderTarget2, this.air);
    this.volumetric.quality = quality;
    if (!added) return;
    this.composer.insertPass(this.volumetric, this.composer.passes.indexOf(this.bloom));
    // switched on mid-drive: link ahead of the first frame that needs it
    if (this.warmed && !this.unwarmed) void this.compileScattering();
  }

  private async compileScattering(): Promise<void> {
    const volumetric = this.volumetric!;
    const renderer = this.renderer;
    const previous = renderer.getRenderTarget();
    let linked: Promise<unknown>;
    try {
      renderer.setRenderTarget(volumetric.target);
      linked = renderer.compileAsync(new THREE.Mesh(QUAD, volumetric.material), this.camera);
    } finally {
      renderer.setRenderTarget(previous);
    }
    await linked.catch(() => {
      /* the first frame that draws it compiles it instead */
    });
  }

  /** Tied to the glow, so that speed blur taking a frame into the composer never changes its colour. */
  private shareGrade(): void {
    const { uGrade, uGradeShadow, uGradeHighlight } = this.output.uniforms;
    const grade = this.grade;
    if (!grade || !this.gradeAllowed) {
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
    this.composer.renderTarget2.depthTexture?.dispose();
    // out of the pass list while the blur is off, but its programs are still held
    if (!this.velocity) this.motionPass?.dispose();
    for (const pass of this.composer.passes) pass.dispose();
    this.composer.dispose();
    this.spare?.dispose();
    this.flareOverlay.dispose();
  }

  private composes(): boolean {
    const volumetric = (this.volumetric?.quality ?? "off") !== "off";
    return this.samples > 0 && (this.gradeAllowed || this.glowAllowed || this.blurAllowed || volumetric || this.scattering.length > 0);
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
    const pending: Promise<unknown>[] = this.velocity?.compile(renderer) ?? [];
    if (this.volumetric && this.volumetric.quality !== "off") pending.push(this.compileScattering());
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
