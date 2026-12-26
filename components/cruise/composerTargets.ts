import type * as THREE from "three";
import type { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import type { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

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

/** Fullscreen passes never depth-test, so the ping-pong target and the bloom chain need no depth buffer. Call before the first render. */
export function dropPostDepth(composer: EffectComposer, bloom: UnrealBloomPass): void {
  const targets = [
    composer.renderTarget1,
    bloom.renderTargetBright,
    ...bloom.renderTargetsHorizontal,
    ...bloom.renderTargetsVertical,
  ];
  for (const t of targets) t.depthBuffer = false;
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
