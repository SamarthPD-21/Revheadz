import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";

export function speedBlurPass(): ShaderPass {
  const pass = new ShaderPass({
    uniforms: { tDiffuse: { value: null }, amount: { value: 0 } },
    vertexShader: `varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform sampler2D tDiffuse; uniform float amount; varying vec2 vUv;
      void main() {
        vec2 radial = vUv - vec2(0.5, 0.54);
        float edge = smoothstep(0.2, 0.65, length(radial));
        vec2 offset = radial * amount * edge;
        vec4 color = texture2D(tDiffuse, vUv) * 0.4;
        color += texture2D(tDiffuse, vUv + offset) * 0.2;
        color += texture2D(tDiffuse, vUv - offset) * 0.2;
        color += texture2D(tDiffuse, vUv + offset * 0.5) * 0.1;
        color += texture2D(tDiffuse, vUv - offset * 0.5) * 0.1;
        gl_FragColor = color;
      }`,
  });
  pass.enabled = false;
  return pass;
}
