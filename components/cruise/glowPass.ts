import * as THREE from "three";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";

const ACROSS = new THREE.Vector2(1, 0);
const DOWN = new THREE.Vector2(0, 1);

/**
 * The bloom chain without its last step. The stock pass blends the glow back over the frame it read,
 * which here is the multisampled scene and would resolve it a second time; the glow is left in
 * `texture` instead, for the output pass to add.
 */
export class GlowPass extends UnrealBloomPass {
  private readonly quad = new FullScreenQuad();
  private readonly keptClear = new THREE.Color();

  get texture(): THREE.Texture {
    return this.renderTargetsHorizontal[0].texture;
  }

  override render(renderer: THREE.WebGLRenderer, _write: THREE.WebGLRenderTarget, read: THREE.WebGLRenderTarget): void {
    renderer.getClearColor(this.keptClear);
    const alpha = renderer.getClearAlpha();
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setClearColor(this.clearColor, 0);

    const high = this.highPassUniforms as Record<string, THREE.IUniform>;
    high.tDiffuse.value = read.texture;
    high.luminosityThreshold.value = this.threshold;
    this.draw(renderer, this.materialHighPassFilter, this.renderTargetBright);

    let input = this.renderTargetBright;
    for (let i = 0; i < this.separableBlurMaterials.length; i++) {
      const material = this.separableBlurMaterials[i];
      material.uniforms.colorTexture.value = input.texture;
      material.uniforms.direction.value = ACROSS;
      this.draw(renderer, material, this.renderTargetsHorizontal[i]);
      material.uniforms.colorTexture.value = this.renderTargetsHorizontal[i].texture;
      material.uniforms.direction.value = DOWN;
      input = this.renderTargetsVertical[i];
      this.draw(renderer, material, input);
    }

    this.compositeMaterial.uniforms.bloomStrength.value = this.strength;
    this.compositeMaterial.uniforms.bloomRadius.value = this.radius;
    this.compositeMaterial.uniforms.bloomTintColors.value = this.bloomTintColors;
    this.draw(renderer, this.compositeMaterial, this.renderTargetsHorizontal[0]);

    renderer.setClearColor(this.keptClear, alpha);
    renderer.autoClear = autoClear;
  }

  override dispose(): void {
    super.dispose();
    // the stock pass leaves this one behind
    this.materialHighPassFilter.dispose();
    this.quad.dispose();
  }

  private draw(renderer: THREE.WebGLRenderer, material: THREE.Material, target: THREE.WebGLRenderTarget): void {
    this.quad.material = material;
    renderer.setRenderTarget(target);
    renderer.clear();
    this.quad.render(renderer);
  }
}
