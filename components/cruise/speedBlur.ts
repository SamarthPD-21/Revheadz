import * as THREE from "three";
import type { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { OutputShader } from "three/examples/jsm/shaders/OutputShader.js";
import { GRADE_GLSL } from "../../lib/cruise/colorGrade";
import { DEPTH_TOLERANCE } from "../../lib/cruise/scattering";
import { HEIGHT_FOG } from "../../lib/cruise/heightFog";
import { MIN_MOTION, WEIGHT_GLSL } from "../../lib/cruise/motionVectors";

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
      uniform float mist;
      uniform highp sampler2D tMist;
      uniform vec3 uMistColor, uMistSunColor;
      // lays the low mist over this pixel: each quarter-size texel knows how much shows through at
      // its nearest and farthest depth, so an outline never takes its neighbour's mist
      vec3 misted(vec3 color) {
        float depth = texture2D(tDepth, vUv).r;
        float z = uClip.x * uClip.y / (uClip.y - depth * (uClip.y - uClip.x));
        float start = ${HEIGHT_FOG.start.toFixed(1)};
        float d = clamp(z, start, ${HEIGHT_FOG.max.toFixed(1)});
        vec2 p = vUv * uScatterSize - 0.5;
        vec2 f = fract(p);
        vec2 corner = (floor(p) + 0.5) / uScatterSize;
        vec2 sum = vec2(0.0);
        float total = 0.0;
        for (int i = 0; i < 4; i++) {
          vec2 step2 = vec2(mod(float(i), 2.0), floor(float(i) * 0.5));
          vec2 uv = corner + step2 / uScatterSize;
          vec4 m = texture2D(tMist, uv);
          float dn = clamp(texture2D(tScatter, uv).a, start, ${HEIGHT_FOG.max.toFixed(1)});
          float df = clamp(m.b, start, ${HEIGHT_FOG.max.toFixed(1)});
          float through = d < dn
            ? mix(1.0, m.r, (d - start) / max(dn - start, 0.001))
            : mix(m.r, m.g, clamp((d - dn) / max(df - dn, 0.001), 0.0, 1.0));
          vec2 near = mix(1.0 - f, f, step2);
          float w = (near.x * near.y + 0.001) / (0.02 + max(0.0, max(dn - d, d - df)) / d);
          sum += vec2(through, m.a) * w;
          total += w;
        }
        sum /= total;
        return color * sum.x + mix(uMistColor, uMistSunColor, sum.y) * (1.0 - sum.x);
      }
      vec4 lit(vec2 uv) {
        vec4 color = texture2D(tDiffuse, uv);
        if (glow > 0.0) color.rgb += texture2D(tBloom, uv).rgb * glow;
        return color;
      }
      uniform float uMotion;
      uniform int uSamples;
      uniform highp sampler2D tVelocity, tNeighbor;
      uniform vec2 uTexel;
      ${WEIGHT_GLSL}
      // gathers along the fastest movement nearby, each sample counted by depth and its own speed
      vec3 streaked(vec3 centre) {
        vec2 fastest = texture2D(tNeighbor, vUv).rg;
        float reach = length(fastest);
        if (reach < ${MIN_MOTION}) return centre;
        vec3 here = texture2D(tVelocity, vUv).rgb;
        float own = length(here.rg);
        float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
        float total = 1.0 / max(own, 1.0);
        vec3 sum = centre * total;
        for (int i = 0; i < 9; i++) {
          if (i >= uSamples) break;
          float t = (float(i) + 0.5 + jitter * 0.8) / float(uSamples) - 0.5;
          vec2 uv = vUv + fastest * t * uTexel;
          vec3 there = texture2D(tVelocity, uv).rgb;
          float w = motionWeight(abs(t) * reach, own, here.b, length(there.rg), there.b);
          sum += lit(uv).rgb * w;
          total += w;
        }
        return sum / total;
      }
      void main_blur(out vec4 color) {
        color = lit(vUv);
        if (uMotion > 0.0) {
          color.rgb = streaked(color.rgb);
        } else if (amount > 0.0) {
          vec2 radial = vUv - vec2(0.5, 0.54);
          float edge = smoothstep(0.2, 0.65, length(radial));
          vec2 offset = radial * amount * edge;
          color *= 0.4;
          color += lit(vUv + offset) * 0.2;
          color += lit(vUv - offset) * 0.2;
          color += lit(vUv + offset * 0.5) * 0.1;
          color += lit(vUv - offset * 0.5) * 0.1;
        }
        // linear light still: the mist and then the light in the air, ahead of tone mapping
        if (mist > 0.0) color.rgb = misted(color.rgb);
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
 * scattering when `scatter` > 0, and applies velocity motion blur when `uMotion` > 0, or else the
 * radial speed blur when `amount` > 0. The colour grade follows the tone map, at strength `uGrade.z`.
 */
export type SpeedBlurOutputPass = OutputPass & {
  uniforms: {
    amount: { value: number };
    uMotion: { value: number };
    uSamples: { value: number };
    tVelocity: { value: THREE.Texture | null };
    tNeighbor: { value: THREE.Texture | null };
    uTexel: { value: THREE.Vector2 };
    glow: { value: number };
    tBloom: { value: THREE.Texture | null };
    scatter: { value: number };
    tScatter: { value: THREE.Texture | null };
    tDepth: { value: THREE.Texture | null };
    uClip: { value: THREE.Vector2 };
    uScatterSize: { value: THREE.Vector2 };
    mist: { value: number };
    tMist: { value: THREE.Texture | null };
    uMistColor: { value: THREE.Color };
    uMistSunColor: { value: THREE.Color };
    uGradeShadow: { value: THREE.Vector3 };
    uGradeHighlight: { value: THREE.Vector3 };
    uGrade: { value: THREE.Vector3 };
  };
};

export function speedBlurOutputPass(): SpeedBlurOutputPass {
  const pass = new OutputPass() as SpeedBlurOutputPass;
  pass.uniforms.amount = { value: 0 };
  pass.uniforms.uMotion = { value: 0 };
  pass.uniforms.uSamples = { value: 0 };
  pass.uniforms.tVelocity = { value: null };
  pass.uniforms.tNeighbor = { value: null };
  pass.uniforms.uTexel = { value: new THREE.Vector2(1, 1) };
  pass.uniforms.glow = { value: 0 };
  pass.uniforms.tBloom = { value: null };
  pass.uniforms.scatter = { value: 0 };
  pass.uniforms.tScatter = { value: null };
  pass.uniforms.tDepth = { value: null };
  pass.uniforms.uClip = { value: new THREE.Vector2(0.1, 9000) };
  pass.uniforms.uScatterSize = { value: new THREE.Vector2(1, 1) };
  pass.uniforms.mist = { value: 0 };
  pass.uniforms.tMist = { value: null };
  pass.uniforms.uMistColor = { value: new THREE.Color() };
  pass.uniforms.uMistSunColor = { value: new THREE.Color() };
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
