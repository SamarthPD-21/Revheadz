import type * as THREE from "three";
import type { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import type { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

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
  try {
    await renderer.compileAsync(scene, camera);
  } finally {
    renderer.setRenderTarget(previous);
  }
}
