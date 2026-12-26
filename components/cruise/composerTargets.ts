import * as THREE from "three";
import type { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";

/** The most samples, up to `most`, an RGBA16F renderbuffer really takes here; 0 if it cannot be multisampled. */
export function sceneSampleCount(gl: WebGL2RenderingContext, most = 4): number {
  if (!gl.getExtension("EXT_color_buffer_float") && !gl.getExtension("EXT_color_buffer_half_float")) return 0;
  const counts = gl.getInternalformatParameter(gl.RENDERBUFFER, gl.RGBA16F, gl.SAMPLES) as Int32Array | null;
  let best = 0;
  for (const n of counts ?? []) if (n > 1 && n <= most && n > best) best = n;
  return best;
}

/**
 * Only the scene render needs multisampling. It always lands in renderTarget2; the fullscreen
 * passes ping-pong onto renderTarget1 and the resolved result, so those stay single-sampled.
 */
export function setSceneSamples(composer: EffectComposer, samples: number): void {
  composer.renderTarget1.samples = 0;
  if (composer.renderTarget2.samples !== samples) {
    composer.renderTarget2.dispose();
    composer.renderTarget2.samples = samples;
  }
}

/** Swaps leave the buffers either way round; the scene render must start in the multisampled one. */
export function pinSceneTarget(composer: EffectComposer): void {
  composer.readBuffer = composer.renderTarget2;
  composer.writeBuffer = composer.renderTarget1;
}

/** Fullscreen passes never depth-test, so the ping-pong target needs no depth buffer. Call before the first render. */
export function dropPostDepth(composer: EffectComposer): void {
  composer.renderTarget1.depthBuffer = false;
}

function depthTexture(width: number, height: number): THREE.DepthTexture {
  const depth = new THREE.DepthTexture(width, height, THREE.UnsignedIntType);
  depth.minFilter = depth.magFilter = THREE.NearestFilter;
  return depth;
}

/**
 * Gives the scene target a depth texture that later passes can sample, or takes it away. The samples
 * stay as they are. The depth is only copied out on frames that set `resolveDepthBuffer`.
 */
export function setSceneDepth(composer: EffectComposer, on: boolean): void {
  const target = composer.renderTarget2;
  if (on === Boolean(target.depthTexture)) return;
  target.dispose();
  target.depthTexture?.dispose();
  target.depthTexture = on ? depthTexture(target.width, target.height) : null;
  target.resolveDepthBuffer = false;
}

const PROBE_VERTEX = "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }";

/**
 * Draws a known depth into a multisampled target of the scene's format and reads it back through a
 * depth texture, so a device that cannot resolve depth is left on the plain atmosphere.
 */
export function depthResolveSupported(renderer: THREE.WebGLRenderer, samples: number): boolean {
  if (samples <= 0) return false;
  const previous = renderer.getRenderTarget();
  const source = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples, depthTexture: depthTexture(4, 4) });
  const result = new THREE.WebGLRenderTarget(1, 1, { depthBuffer: false });
  const write = new THREE.ShaderMaterial({ vertexShader: PROBE_VERTEX, fragmentShader: "void main() { gl_FragColor = vec4(1.0); }", depthFunc: THREE.AlwaysDepth });
  const read = new THREE.ShaderMaterial({
    uniforms: { tDepth: { value: source.depthTexture } },
    vertexShader: PROBE_VERTEX,
    fragmentShader: "uniform sampler2D tDepth; void main() { gl_FragColor = vec4(texture2D(tDepth, vec2(0.5)).r); }",
    depthTest: false,
    depthWrite: false,
  });
  const quad = new FullScreenQuad(write);
  try {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    gl.getError();
    renderer.setRenderTarget(source);
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    // drawing resolves the multisampled depth into the texture
    quad.render(renderer);
    quad.material = read;
    renderer.setRenderTarget(result);
    quad.render(renderer);
    const pixel = new Uint8Array(4);
    renderer.readRenderTargetPixels(result, 0, 0, 1, 1, pixel);
    return complete && gl.getError() === gl.NO_ERROR && Math.abs(pixel[0] - 128) <= 2;
  } catch {
    return false;
  } finally {
    renderer.setRenderTarget(previous);
    quad.dispose();
    write.dispose();
    read.dispose();
    source.depthTexture?.dispose();
    source.dispose();
    result.dispose();
  }
}

/** Programs differ between the canvas and the HDR scene target, so warm the one the game draws into. */
export async function compileInSceneTarget(
  renderer: THREE.WebGLRenderer,
  composer: EffectComposer,
  scene: THREE.Object3D,
  camera: THREE.Camera,
): Promise<void> {
  const previous = renderer.getRenderTarget();
  pinSceneTarget(composer);
  renderer.setRenderTarget(composer.readBuffer);
  let linked: Promise<unknown>;
  try {
    linked = renderer.compileAsync(scene, camera);
  } finally {
    // the programs are chosen by now; frames drawn while they link must not land in this target
    renderer.setRenderTarget(previous);
  }
  await linked;
}
