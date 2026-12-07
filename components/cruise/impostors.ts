import * as THREE from "three";

export const IMPOSTOR_SIZE = {
  pine: [4.5, 7, 0], broad: [7.2, 7, 0], bush: [4, 2, -0.5], rock: [3.6, 2, -0.7],
} satisfies Record<string, [number, number, number]>;

export const SCENERY_PADDING = 12;

export const sceneryLod = (detailed: boolean): [number, number] => detailed ? [83, 95] : [63, 75];

export function impostorMaterial(kind: keyof typeof IMPOSTOR_SIZE): THREE.MeshStandardMaterial {
  const loader = new THREE.TextureLoader();
  const map = loader.load(`/textures/cruise/${kind}-atlas.webp`);
  map.colorSpace = THREE.SRGBColorSpace;
  const normalMap = loader.load(`/textures/cruise/${kind}-normal.webp`);
  return new THREE.MeshStandardMaterial({ map, normalMap, alphaTest: 0.45, roughness: 1, side: THREE.DoubleSide });
}

export function sceneryTransition(mat: THREE.MeshStandardMaterial, quality: { value: number }, card: boolean, centre: { value: THREE.Vector2 }): void {
  const compile = mat.onBeforeCompile;
  const key = mat.customProgramCacheKey();
  mat.customProgramCacheKey = () => `${key}:scenery:${card}`;
  mat.onBeforeCompile = (shader, renderer) => {
    compile.call(mat, shader, renderer);
    shader.uniforms.uSceneryQuality = quality;
    shader.uniforms.uSceneryCentre = centre;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform vec2 uSceneryCentre; varying float vSceneryDistance;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        vSceneryDistance = length(uSceneryCentre - instanceMatrix[3].xz);
        ${card ? `vec2 eye = cameraPosition.xz - instanceMatrix[3].xz;
        vec2 localEye = mat2(instanceMatrix[0].x, instanceMatrix[2].x, instanceMatrix[0].z, instanceMatrix[2].z) * eye;
        float angle = atan(localEye.x, localEye.y);
        float frame = mod(floor(angle * 1.273239545 + 0.5) + 8.0, 8.0);
        vMapUv = vec2((uv.x + frame) / 8.0, uv.y);
        vNormalMapUv = vMapUv;` : ""}`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uSceneryQuality; varying float vSceneryDistance;")
      .replace("#include <alphatest_fragment>", `#include <alphatest_fragment>
        float end = mix(75.0, 95.0, step(0.5, uSceneryQuality));
        float fade = smoothstep(end - 12.0, end, vSceneryDistance);
        float screenDoor = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        if (${card ? "screenDoor >= fade" : "screenDoor < fade"}) discard;`);
  };
}
