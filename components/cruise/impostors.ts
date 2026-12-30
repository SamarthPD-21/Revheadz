import * as THREE from "three";
import { FOLIAGE_LIGHT_GLSL } from "../../lib/cruise/foliage";
import { SCENERY_FADE, SCENERY_THINNING, SCENERY_VIEWS } from "../../lib/cruise/scenery";

export const SPRING_LEAVES = `
vec3 springLeaves(vec3 color, float seed, float fleck, bool blossom) {
  float light = dot(color, vec3(0.2126,0.7152,0.0722));
  vec3 leaf = vec3(0.52,0.78,0.19) * (0.45 + light * 1.8);
  if (blossom && seed < 0.3 && fleck > 0.25) {
    leaf = mix(vec3(0.98,0.86,0.78), vec3(0.94,0.48,0.64), step(0.15,seed)) * (0.65 + light);
  }
  return leaf;
}`;

export const IMPOSTOR_SIZE = {
  pine: [4.5, 7, 0], broad: [7.2, 7, 0], bush: [4, 2, -0.5], rock: [3.6, 2, -0.7],
} satisfies Record<string, [number, number, number]>;

export const sceneryLod = (detailed: boolean): [number, number] => detailed ? [83, 95] : [63, 75];

export function sceneryTexture(url: string): THREE.Texture {
  let done!: () => void;
  const ready = new Promise<void>((resolve) => { done = resolve; });
  const texture = new THREE.TextureLoader().load(url, done, undefined, done);
  texture.userData.ready = ready;
  return texture;
}

export interface FoliageUniformsLike {
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uHemisphere: { value: THREE.Color };
  uGroundLight: { value: THREE.Color };
  uNight: { value: number };
  uRain: { value: number };
  uFoliageQuality: { value: number };
  uWindDir: { value: THREE.Vector2 };
}

export function impostorMaterial(kind: keyof typeof IMPOSTOR_SIZE, season = { value: 1 }): THREE.MeshStandardMaterial {
  const map = sceneryTexture(`/textures/cruise/${kind}-atlas.webp`);
  map.colorSpace = THREE.SRGBColorSpace;
  const normalMap = sceneryTexture(`/textures/cruise/${kind}-normal.webp`);
  const mat = new THREE.MeshStandardMaterial({ map, normalMap, alphaTest: 0.45, roughness: 1, side: THREE.DoubleSide });
  mat.alphaToCoverage = true;
  if (kind !== "rock") {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uSeason = season;
      shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nuniform float uSeason;");
    };
    mat.userData.seasonal = true;
    const [, height, bottom] = IMPOSTOR_SIZE[kind];
    mat.userData.span = new THREE.Vector2(bottom, height);
    mat.userData.blossom = kind !== "pine";
  }
  return mat;
}

export function sceneryTransition(mat: THREE.MeshStandardMaterial, quality: { value: number }, card: boolean, reach = { value: 560 }, density = { value: 1 }, foliage?: FoliageUniformsLike): void {
  const compile = mat.onBeforeCompile;
  const key = mat.customProgramCacheKey();
  mat.customProgramCacheKey = () => `${key}:scenery:${card}:${!!foliage}:${!!mat.userData.blossom}`;
  // rocks take the same light as their near meshes, so only trees and bushes get the leaf terms
  const leafy = card && !!mat.userData.seasonal;
  mat.onBeforeCompile = (shader, renderer) => {
    compile.call(mat, shader, renderer);
    shader.uniforms.uSceneryQuality = quality;
    shader.uniforms.uSceneryReach = reach;
    shader.uniforms.uSceneryDensity = density;
    const f = foliage ?? {
      uSunDir: { value: new THREE.Vector3(0.3, 0.9, 0.2) },
      uSunColor: { value: new THREE.Color(1, 0.96, 0.86) },
      uHemisphere: { value: new THREE.Color(0.75, 0.84, 1) },
      uGroundLight: { value: new THREE.Color(0.2, 0.24, 0.17) },
      uNight: { value: 0 },
      uRain: { value: 0 },
      uFoliageQuality: { value: 1 },
      uWindDir: { value: new THREE.Vector2(0.82, 0.57) },
    };
    shader.uniforms.uSunDir = f.uSunDir;
    shader.uniforms.uSunColor = f.uSunColor;
    shader.uniforms.uHemisphere = f.uHemisphere;
    shader.uniforms.uGroundLight = f.uGroundLight;
    shader.uniforms.uNight = f.uNight;
    shader.uniforms.uRain = f.uRain;
    shader.uniforms.uFoliageQuality = f.uFoliageQuality;
    shader.uniforms.uWindDir = f.uWindDir;
    const hasWindDir = shader.vertexShader.includes("uniform vec2 uWindDir;");
    const hasFoliageUniforms = shader.fragmentShader.includes("uniform vec3 uSunDir;");
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform float uSceneryQuality;" + (hasWindDir ? "" : " uniform vec2 uWindDir;") + " varying float vSceneryDistance; varying vec3 vSceneryWorld;" + (card ? " attribute float sceneryRank; varying float vSceneryRank; varying float vSceneryHeight; varying vec2 vSceneryNextUv; varying float vSceneryBlend; varying float vScenerySeed;" : ""))
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        vSceneryDistance = distance(cameraPosition.xz, instanceMatrix[3].xz);
        ${card ? `vec2 eye = cameraPosition.xz - instanceMatrix[3].xz;
        vec2 localEye = mat2(instanceMatrix[0].x, instanceMatrix[2].x, instanceMatrix[0].z, instanceMatrix[2].z) * eye;
        float angle = atan(localEye.x, localEye.y);
        float frame = mod(angle * ${(SCENERY_VIEWS / (Math.PI * 2)).toFixed(10)} + ${SCENERY_VIEWS.toFixed(1)}, ${SCENERY_VIEWS.toFixed(1)});
        vSceneryBlend = fract(frame);
        vSceneryRank = sceneryRank;
        vScenerySeed = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898,78.233))) * 43758.5453);
        vSceneryHeight = uv.y;
        float inset = clamp(uv.x, 0.002, 0.998);
        vSceneryNextUv = vec2((inset + mod(floor(frame) + 1.0, ${SCENERY_VIEWS.toFixed(1)})) / ${SCENERY_VIEWS.toFixed(1)}, uv.y);
        vMapUv = vec2((inset + floor(frame)) / ${SCENERY_VIEWS.toFixed(1)}, uv.y);
        ${mat.userData.seasonal ? `float treeSeed = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898,78.233))) * 43758.5453);
        float variety = step(0.5, treeSeed);
        float season = uSeason > 1.5 && uSeason < 2.5 && treeSeed < 0.15 ? 1.0 : uSeason;
        float row = 7.0 - (season * 2.0 + variety);
        vMapUv.y = (clamp(uv.y, 0.002, 0.998) + row) / 8.0;
        vSceneryNextUv.y = vMapUv.y;` : ""}
        vNormalMapUv = vMapUv;` : ""}`)
      .replace("#include <project_vertex>", `#include <project_vertex>
        float sceneryEnd = mix(75.0, 95.0, step(0.5, uSceneryQuality));
        vSceneryWorld = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
        if (${card ? "vSceneryDistance < sceneryEnd - 12.0" : "vSceneryDistance > sceneryEnd"}) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uSceneryQuality; uniform float uSceneryReach; uniform float uSceneryDensity;" + (hasFoliageUniforms ? "" : " uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uHemisphere; uniform vec3 uGroundLight; uniform float uNight; uniform float uRain; uniform float uFoliageQuality;") + " varying float vSceneryDistance; varying vec3 vSceneryWorld;" + (card ? " varying float vSceneryRank; varying float vSceneryHeight; varying vec2 vSceneryNextUv; varying float vSceneryBlend; varying float vScenerySeed;" : ""))
      .replace("#include <color_fragment>", `#include <color_fragment>
        ${card ? "diffuseColor.rgb *= mix(0.72, 1.0, smoothstep(0.0, 0.3, vSceneryHeight));" : ""}
        ${leafy ? "float sceneryOcclusion = foliageOcclusion(uCardSpan.x + vSceneryHeight * uCardSpan.y); diffuseColor.rgb *= mix(0.75, 1.0, sceneryOcclusion) * foliageWet(uRain);" : ""}`)
      .replace("#include <alphatest_fragment>", `#include <alphatest_fragment>
        float end = mix(75.0, 95.0, step(0.5, uSceneryQuality));
        float fade = smoothstep(end - 12.0, end, vSceneryDistance);
        float screenDoor = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        if (${card ? "screenDoor >= fade" : "screenDoor < fade"}) discard;`);
    if (card) {
      if (leafy) {
        shader.uniforms.uCardSpan = { value: mat.userData.span };
        shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nuniform float uSeason; uniform vec2 uCardSpan;\n" + SPRING_LEAVES + FOLIAGE_LIGHT_GLSL);
      }
      const blendedNormal = THREE.ShaderChunk.normal_fragment_maps.replace(
        "vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;",
        "vec3 mapN = normalize((texture2D(normalMap, vNormalMapUv).xyz * 2.0 - 1.0) * sceneryWeights.x + (texture2D(normalMap, vSceneryNextUv).xyz * 2.0 - 1.0) * sceneryWeights.y + vec3(0.0, 0.0, 0.0001));",
      );
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <map_fragment>", `
          float coverage = uSceneryDensity * (1.0 - smoothstep(uSceneryReach - ${SCENERY_FADE.toFixed(1)}, uSceneryReach, vSceneryDistance)) / max(1.0, vSceneryDistance * ${SCENERY_THINNING});
          float coverageDoor = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
          if (coverageDoor >= clamp((coverage - vSceneryRank) / 0.08 + 0.5, 0.0, 1.0)) discard;
          vec4 sceneryA = texture2D(map, vMapUv);
          vec4 sceneryB = texture2D(map, vSceneryNextUv);
          vec2 sceneryWeights = vec2((1.0 - vSceneryBlend) * sceneryA.a, vSceneryBlend * sceneryB.a);
          float sceneryAlpha = sceneryWeights.x + sceneryWeights.y;
          diffuseColor *= vec4((sceneryA.rgb * sceneryWeights.x + sceneryB.rgb * sceneryWeights.y) / max(0.0001, sceneryAlpha), sceneryAlpha);
          ${mat.userData.seasonal ? `if (uSeason < 0.5 && vSceneryHeight > 0.3) diffuseColor.rgb = springLeaves(diffuseColor.rgb, vScenerySeed, fract(sin(dot(floor(vMapUv * vec2(256.0,512.0)),vec2(13.1,7.7)))*437.5), ${mat.userData.blossom ? "true" : "false"});` : ""}`)
        .replace("#include <normal_fragment_maps>", blendedNormal);
      if (leafy) shader.fragmentShader = shader.fragmentShader.replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
          foliageShade(reflectedLight.directDiffuse, reflectedLight.indirectDiffuse, diffuseColor.rgb, uSunColor, normalize(uSunDir),
            normalize(inverseTransformDirection(normal, viewMatrix)), normalize(cameraPosition - vSceneryWorld), 1.0, sceneryOcclusion, uNight, uRain, uFoliageQuality);`);
    }
  };
}
