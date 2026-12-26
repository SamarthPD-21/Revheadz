import * as THREE from "three";
import type { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { OutputShader } from "three/examples/jsm/shaders/OutputShader.js";
import { GRADE_GLSL } from "../../lib/cruise/colorGrade";
import { DEPTH_TOLERANCE } from "../../lib/cruise/scattering";

const SAMPLE = "gl_FragColor = texture2D( tDiffuse, vUv );";
const TRANSFER = "#ifdef SRGB_TRANSFER";

// the glow is added wherever the frame is read, so the blur smears it along with the scene
const BLUR = `uniform float amount;
      uniform float glow;
      uniform sampler2D tBloom;
      uniform float scatter;
      uniform highp sampler2D tScatter, tDepth;
      uniform vec2 uClip, uScatterSize;
      // the quarter-size scattering, taking only the texels that lie at this pixel's depth
      vec3 scattered() {
        float depth = texture2D(tDepth, vUv).r;
        float z = uClip.x * uClip.y / (uClip.y - depth * (uClip.y - uClip.x));
        vec2 p = vUv * uScatterSize - 0.5;
        vec2 f = fract(p);
        vec2 corner = (floor(p) + 0.5) / uScatterSize;
        vec3 sum = vec3(0.0);
        float total = 0.0;
        for (int i = 0; i < 4; i++) {
          vec2 step2 = vec2(mod(float(i), 2.0), floor(float(i) * 0.5));
          vec4 s = texture2D(tScatter, corner + step2 / uScatterSize);
          vec2 near = mix(1.0 - f, f, step2);
          float accept = 1.0 - smoothstep(${DEPTH_TOLERANCE.full}, ${DEPTH_TOLERANCE.none}, s.a / max(z, 0.01) - 1.0);
          float w = accept * (near.x * near.y + 0.001) / (0.01 + abs(z - s.a) / max(min(z, s.a), 0.01));
          sum += s.rgb * min(1.0, z / max(s.a, 0.01)) * w;
          total += w;
        }
        // where every texel lies behind the pixel there is nothing to take, not an average of them
        return sum / max(total, 0.25);
      }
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
        // linear light still: added ahead of tone mapping
        if (scatter > 0.0) color.rgb += scattered();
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
 * Output pass (tone map + colour transfer) that also adds `tBloom` when `glow` > 0, the air's
 * scattering when `scatter` > 0, and applies the radial speed blur when `amount` > 0. The colour grade follows the tone map, at strength `uGrade.z`.
 */
export type SpeedBlurOutputPass = OutputPass & {
  uniforms: {
    amount: { value: number };
    glow: { value: number };
    tBloom: { value: THREE.Texture | null };
    scatter: { value: number };
    tScatter: { value: THREE.Texture | null };
    tDepth: { value: THREE.Texture | null };
    uClip: { value: THREE.Vector2 };
    uScatterSize: { value: THREE.Vector2 };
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
  pass.uniforms.scatter = { value: 0 };
  pass.uniforms.tScatter = { value: null };
  pass.uniforms.tDepth = { value: null };
  pass.uniforms.uClip = { value: new THREE.Vector2(0.1, 9000) };
  pass.uniforms.uScatterSize = { value: new THREE.Vector2(1, 1) };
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
