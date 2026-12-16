import type { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";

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
