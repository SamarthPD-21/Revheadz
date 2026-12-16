import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { OutputShader } from "three/examples/jsm/shaders/OutputShader.js";

const SAMPLE = "gl_FragColor = texture2D( tDiffuse, vUv );";

const BLUR = `uniform float amount;
      void main_blur(out vec4 color) {
        color = texture2D( tDiffuse, vUv );
        if (amount > 0.0) {
          vec2 radial = vUv - vec2(0.5, 0.54);
          float edge = smoothstep(0.2, 0.65, length(radial));
          vec2 offset = radial * amount * edge;
          color *= 0.4;
          color += texture2D(tDiffuse, vUv + offset) * 0.2;
          color += texture2D(tDiffuse, vUv - offset) * 0.2;
          color += texture2D(tDiffuse, vUv + offset * 0.5) * 0.1;
          color += texture2D(tDiffuse, vUv - offset * 0.5) * 0.1;
        }
      }`;

export function fuseSpeedBlur(shader: string): string {
  if (!shader.includes(SAMPLE)) throw new Error("output shader changed: cannot fuse speed blur");
  return shader
    .replace("varying vec2 vUv;", `varying vec2 vUv;\n${BLUR}`)
    .replace(SAMPLE, "main_blur(gl_FragColor);");
}

/** Output pass (tone map + colour transfer) that also applies the radial speed blur when `amount` > 0. */
export type SpeedBlurOutputPass = OutputPass & { uniforms: { amount: { value: number } } };

export function speedBlurOutputPass(): SpeedBlurOutputPass {
  const pass = new OutputPass() as SpeedBlurOutputPass;
  pass.uniforms.amount = { value: 0 };
  pass.material.fragmentShader = fuseSpeedBlur(OutputShader.fragmentShader);
  return pass;
}
