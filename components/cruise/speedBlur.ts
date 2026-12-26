import type * as THREE from "three";
import type { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { OutputShader } from "three/examples/jsm/shaders/OutputShader.js";

const SAMPLE = "gl_FragColor = texture2D( tDiffuse, vUv );";

// the glow is added wherever the frame is read, so the blur smears it along with the scene
const BLUR = `uniform float amount;
      uniform float glow;
      uniform sampler2D tBloom;
      vec4 lit(vec2 uv) {
        vec4 color = texture2D(tDiffuse, uv);
        if (glow > 0.0) color.rgb += texture2D(tBloom, uv).rgb * glow;
        return color;
      }
      void main_blur(out vec4 color) {
        color = lit(vUv);
        if (amount > 0.0) {
          vec2 radial = vUv - vec2(0.5, 0.54);
          float edge = smoothstep(0.2, 0.65, length(radial));
          vec2 offset = radial * amount * edge;
          color *= 0.4;
          color += lit(vUv + offset) * 0.2;
          color += lit(vUv - offset) * 0.2;
          color += lit(vUv + offset * 0.5) * 0.1;
          color += lit(vUv - offset * 0.5) * 0.1;
        }
      }`;

export function fuseSpeedBlur(shader: string): string {
  if (!shader.includes(SAMPLE)) throw new Error("output shader changed: cannot fuse speed blur");
  return shader
    .replace("varying vec2 vUv;", `varying vec2 vUv;\n${BLUR}`)
    .replace(SAMPLE, "main_blur(gl_FragColor);")
    // the scene's alpha marks glow sources; the canvas must stay solid
    .replace(/\}\s*$/, "  gl_FragColor.a = 1.0;\n\t\t}");
}

/**
 * Output pass (tone map + colour transfer) that also adds `tBloom` when `glow` > 0 and applies the
 * radial speed blur when `amount` > 0.
 */
export type SpeedBlurOutputPass = OutputPass & {
  uniforms: { amount: { value: number }; glow: { value: number }; tBloom: { value: THREE.Texture | null } };
};

export function speedBlurOutputPass(): SpeedBlurOutputPass {
  const pass = new OutputPass() as SpeedBlurOutputPass;
  pass.uniforms.amount = { value: 0 };
  pass.uniforms.glow = { value: 0 };
  pass.uniforms.tBloom = { value: null };
  pass.material.fragmentShader = fuseSpeedBlur(OutputShader.fragmentShader);
  return pass;
}

/**
 * The pass picks its tone mapping and colour defines on its first draw. Run that once with nothing
 * drawn, so the program compiled ahead is the one drawn with later.
 */
export function primeOutput(renderer: THREE.WebGLRenderer, pass: SpeedBlurOutputPass, composer: EffectComposer): void {
  const { outputColorSpace, toneMapping, toneMappingExposure } = renderer;
  const silent = { outputColorSpace, toneMapping, toneMappingExposure, setRenderTarget() {}, render() {}, clear() {} };
  pass.render(silent as unknown as THREE.WebGLRenderer, composer.writeBuffer, composer.readBuffer, 0, false);
}
