import * as THREE from "three";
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

export function impostorMaterial(kind: keyof typeof IMPOSTOR_SIZE, season = { value: 1 }): THREE.MeshStandardMaterial {
  const map = sceneryTexture(`/textures/cruise/${kind}-atlas.webp`);
  map.colorSpace = THREE.SRGBColorSpace;
  const normalMap = sceneryTexture(`/textures/cruise/${kind}-normal.webp`);
  const mat = new THREE.MeshStandardMaterial({ map, normalMap, alphaTest: 0.45, roughness: 1, side: THREE.DoubleSide });
  if (kind !== "rock") {
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uSeason = season;
      shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nuniform float uSeason;");
    };
    mat.userData.seasonal = true;
    mat.userData.blossom = kind !== "pine";
  }
  return mat;
}

export function sceneryTransition(mat: THREE.MeshStandardMaterial, quality: { value: number }, card: boolean, centre: { value: THREE.Vector2 }, reach = { value: 560 }, density = { value: 1 }): void {
  const compile = mat.onBeforeCompile;
  const key = mat.customProgramCacheKey();
  mat.customProgramCacheKey = () => `${key}:scenery:${card}`;
  mat.onBeforeCompile = (shader, renderer) => {
    compile.call(mat, shader, renderer);
    shader.uniforms.uSceneryQuality = quality;
    shader.uniforms.uSceneryCentre = centre;
    shader.uniforms.uSceneryReach = reach;
    shader.uniforms.uSceneryDensity = density;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nuniform vec2 uSceneryCentre; varying float vSceneryDistance;" + (card ? " attribute float sceneryRank; varying float vSceneryRank; varying float vSceneryHeight; varying vec2 vSceneryNextUv; varying float vSceneryBlend; varying float vScenerySeed;" : ""))
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        vSceneryDistance = length(uSceneryCentre - instanceMatrix[3].xz);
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
        vNormalMapUv = vMapUv;` : ""}`);
    shader.vertexShader = shader.vertexShader.replace("#include <project_vertex>", `#include <project_vertex>
      float sceneryEnd = mix(75.0, 95.0, step(0.5, uSceneryQuality));
      if (${card ? "vSceneryDistance < sceneryEnd - 12.0" : "vSceneryDistance > sceneryEnd"}) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);`)
      .replace("uniform vec2 uSceneryCentre;", "uniform vec2 uSceneryCentre; uniform float uSceneryQuality;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uSceneryQuality; varying float vSceneryDistance;" + (card ? " uniform float uSceneryReach; uniform float uSceneryDensity; varying float vSceneryRank; varying float vSceneryHeight; varying vec2 vSceneryNextUv; varying float vSceneryBlend; varying float vScenerySeed;" : ""))
      .replace("#include <color_fragment>", `#include <color_fragment>
        ${card ? "diffuseColor.rgb *= mix(0.72, 1.0, smoothstep(0.0, 0.3, vSceneryHeight));" : ""}`)
      .replace("#include <alphatest_fragment>", `#include <alphatest_fragment>
        float end = mix(75.0, 95.0, step(0.5, uSceneryQuality));
        float fade = smoothstep(end - 12.0, end, vSceneryDistance);
        float screenDoor = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        if (${card ? "screenDoor >= fade" : "screenDoor < fade"}) discard;`);
    if (card) {
      if (mat.userData.seasonal) shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nuniform float uSeason;\n" + SPRING_LEAVES);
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
        .replace("#include <normal_fragment_maps>", THREE.ShaderChunk.normal_fragment_maps.replace(
          "vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;",
          `vec3 mapN = normalize((texture2D(normalMap, vNormalMapUv).xyz * 2.0 - 1.0) * sceneryWeights.x + (texture2D(normalMap, vSceneryNextUv).xyz * 2.0 - 1.0) * sceneryWeights.y + vec3(0.0, 0.0, 0.0001));`,
        ));
    }
  };
}
