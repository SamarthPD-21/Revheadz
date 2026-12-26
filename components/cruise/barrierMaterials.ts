import * as THREE from "three";
import type { SurfaceDetail } from "./surfaceTextures";

export function barrierMaterial(timber: boolean, surface?: SurfaceDetail): THREE.MeshStandardMaterial {
  const mat = new THREE.MeshStandardMaterial({ color: timber ? 0x998a72 : 0xa09e8d, roughness: 0.98, side: THREE.DoubleSide });
  mat.customProgramCacheKey = () => `barrier:${timber}`;
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vBarrierUv;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvBarrierUv = uv;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        varying vec2 vBarrierUv;
        float barrierHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }`)
      .replace("#include <color_fragment>", `#include <color_fragment>
        vec2 p = vBarrierUv;
        ${timber ? `float grain = sin(p.x * 48.0 + sin(p.x * 2.8 + p.y * 35.0) * 1.8 + p.y * 410.0);
        float fine = sin(p.x * 113.0 + p.y * 930.0);
        float detail = 1.0 - smoothstep(18.0, 75.0, length(vViewPosition));
        float weather = sin(p.x * 1.7 + p.y * 18.0) * 0.08;
        diffuseColor.rgb *= 0.76 + weather + detail * (grain * 0.11 + fine * 0.035);
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.68, 0.76, 0.57), (1.0 - smoothstep(0.0, 0.3, p.y)) * 0.4);`
        : `float course = floor(p.y / 0.19);
        vec2 cell = vec2(p.x / 0.43 + mod(course, 2.0) * 0.5, p.y / 0.19);
        vec2 edge = min(fract(cell), 1.0 - fract(cell));
        vec2 aa = max(fwidth(cell), vec2(0.005));
        vec2 joint = smoothstep(vec2(0.025), vec2(0.025) + aa, edge);
        float stone = joint.x * joint.y;
        float variation = barrierHash(floor(cell));
        float detail = 1.0 - smoothstep(0.12, 0.75, max(aa.x, aa.y));
        diffuseColor.rgb *= mix(0.84, mix(0.35, 0.72 + variation * 0.4, stone), detail);
        float moss = (1.0 - smoothstep(0.03, 0.38, p.y)) * (0.45 + 0.25 * sin(p.x * 3.1));
        diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.52, 0.78, 0.35), moss);`}`);
  };
  if (timber) surface?.apply(mat, "timber", { scale: 1 / 1.2 });
  return mat;
}
