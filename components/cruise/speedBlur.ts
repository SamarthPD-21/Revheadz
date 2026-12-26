import * as THREE from "three";
import type { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { OutputShader } from "three/examples/jsm/shaders/OutputShader.js";
import { GRADE_GLSL } from "../../lib/cruise/colorGrade";

const SAMPLE = "gl_FragColor = texture2D( tDiffuse, vUv );";
const TRANSFER = "#ifdef SRGB_TRANSFER";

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
  if (!shader.includes(SAMPLE) || !shader.includes(TRANSFER)) throw new Error("output shader changed: cannot fuse speed blur");
  return shader
    .replace("varying vec2 vUv;", `varying vec2 vUv;\n${BLUR}\n      ${GRADE_GLSL}`)
    .replace(SAMPLE, "main_blur(gl_FragColor);")
    // tone mapped and still linear here
    .replace(TRANSFER, `gl_FragColor.rgb = applyGrade(gl_FragColor.rgb);\n\n\t\t\t${TRANSFER}`)
    // the scene's alpha marks glow sources; the canvas must stay solid
    .replace(/\}\s*$/, "  gl_FragColor.a = 1.0;\n\t\t}");
}

/**
 * Output pass (tone map + colour transfer) that also adds `tBloom` when `glow` > 0 and applies the
 * radial speed blur when `amount` > 0. The colour grade follows the tone map, at strength `uGrade.z`.
 */
export type SpeedBlurOutputPass = OutputPass & {
  uniforms: {
    amount: { value: number };
    glow: { value: number };
    tBloom: { value: THREE.Texture | null };
    uGradeShadow: { value: THREE.Vector3 };
    uGradeHighlight: { value: THREE.Vector3 };
    uGrade: { value: THREE.Vector3 };
  };
};

export function speedBlurOutputPass(): SpeedBlurOutputPass {
  const pass = new OutputPass() as SpeedBlurOutputPass;
  pass.uniforms.amount = { value: 0 };
  pass.uniforms.glow = { value: 0 };
  pass.uniforms.tBloom = { value: null };
  pass.uniforms.uGradeShadow = { value: new THREE.Vector3(1, 1, 1) };
  pass.uniforms.uGradeHighlight = { value: new THREE.Vector3(1, 1, 1) };
  pass.uniforms.uGrade = { value: new THREE.Vector3(0, 1, 0) };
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
