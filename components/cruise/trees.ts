import * as THREE from "three";
import pine from "./pine-mesh.json";
import broad from "./broad-mesh.json";
import bush from "./bush-mesh.json";
import { sceneryTexture, SPRING_LEAVES } from "./impostors";
import { FOLIAGE_LIGHT_GLSL } from "../../lib/cruise/foliage";
import { packedNormalsAttribute, packedPositionsAttribute } from "../../lib/cruise/meshPacking";

export type Tree = "pine" | "broad" | "bush";
const meshes = { pine, broad, bush };

export interface FoliageUniforms {
  uSunDir: { value: THREE.Vector3 };
  uSunColor: { value: THREE.Color };
  uHemisphere: { value: THREE.Color };
  uGroundLight: { value: THREE.Color };
  uNight: { value: number };
  uRain: { value: number };
  uFoliageQuality: { value: number };
}

function packTreeGeometry(kind: Tree): THREE.BufferGeometry {
  const [first, second] = meshes[kind];
  const g = new THREE.BufferGeometry();
  const posA = new Float32Array(first.position);
  const posB = new Float32Array(second.position);
  // common decode over both variants so the shared shader uniform works for both
  const combined = new Float32Array(posA.length + posB.length);
  combined.set(posA, 0);
  combined.set(posB, posA.length);
  const posPacked = packedPositionsAttribute(combined, combined.length / 3);
  const packedA = (posPacked.attr.array as Int16Array).slice(0, posA.length);
  const packedB = (posPacked.attr.array as Int16Array).slice(posA.length);
  g.setAttribute("position", new THREE.Int16BufferAttribute(packedA, 3, true));
  g.setAttribute("positionOther", new THREE.Int16BufferAttribute(packedB, 3, true));

  const norA = new Float32Array(first.normal);
  const norB = new Float32Array(second.normal);
  g.setAttribute("normal", packedNormalsAttribute(norA, norA.length / 3).attr);
  g.setAttribute("normalOther", packedNormalsAttribute(norB, norB.length / 3).attr);

  const uvA = new Float32Array(first.uv);
  const uvB = new Float32Array(second.uv);
  // clamp foliage UVs before packing
  const inset = 4 / 512;
  for (const uv of [uvA, uvB]) {
    const variant = uv === uvA ? 0 : 1;
    const start = 0.5 + variant * 0.25;
    for (let i = 0; i < uv.length / 2; i++) {
      if (first.foliage[i]) uv[i * 2] = THREE.MathUtils.clamp(uv[i * 2], start + inset, start + 0.25 - inset);
    }
  }
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uvA, 2));
  g.setAttribute("uvOther", new THREE.Float32BufferAttribute(uvB, 2));
  g.setAttribute("foliage", new THREE.Float32BufferAttribute(first.foliage, 1));
  g.setIndex(first.index);
  g.userData.meshDecode = posPacked.decode;
  const packedBytes = (g.getAttribute("position").array as ArrayBufferView).byteLength
    + (g.getAttribute("positionOther").array as ArrayBufferView).byteLength
    + (g.getAttribute("normal").array as ArrayBufferView).byteLength
    + (g.getAttribute("normalOther").array as ArrayBufferView).byteLength
    + (g.getAttribute("uv").array as ArrayBufferView).byteLength
    + (g.getAttribute("uvOther").array as ArrayBufferView).byteLength
    + (g.getAttribute("foliage").array as ArrayBufferView).byteLength
    + (g.index!.array as ArrayBufferView).byteLength;
  const originalBytes = (posA.length + posB.length + norA.length + norB.length + uvA.length + uvB.length + first.foliage.length) * 4 + first.index.length * 2;
  g.userData.packedBytes = packedBytes;
  g.userData.originalAttributeBytes = originalBytes;
  g.userData.packedAttributeBytes = packedBytes;
  return g;
}

export function treeGeometry(kind: Tree): THREE.BufferGeometry {
  return packTreeGeometry(kind);
}

export function treeMaterial(kind: Tree): THREE.MeshStandardMaterial {
  const map = sceneryTexture(`/textures/cruise/${kind}-leaves.webp`);
  map.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.MeshStandardMaterial({ map, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.95, envMapIntensity: 0.3 });
  mat.alphaToCoverage = true;
  return mat;
}

/** Both silhouettes share a batch, texture and triangle count. */
export function treeShape(material: THREE.Material, season: { value: number }, pine: boolean, depth = false, foliage?: FoliageUniforms): void {
  const compile = material.onBeforeCompile;
  material.customProgramCacheKey = () => `tree:${pine}:${depth}:${!!foliage}`;
  const decodeUniforms = { uDecodeOffset: { value: new THREE.Vector3(0, 0, 0) }, uDecodeScale: { value: new THREE.Vector3(1, 1, 1) } };
  (material.userData as Record<string, unknown>).decodeUniforms = decodeUniforms;
  material.onBeforeCompile = (shader, renderer) => {
    compile.call(material, shader, renderer);
    shader.uniforms.uSeason = season;
    shader.uniforms.uDecodeOffset = decodeUniforms.uDecodeOffset;
    shader.uniforms.uDecodeScale = decodeUniforms.uDecodeScale;
    const f = foliage ?? {
      uSunDir: { value: new THREE.Vector3(0.3, 0.9, 0.2) },
      uSunColor: { value: new THREE.Color(1, 0.96, 0.86) },
      uHemisphere: { value: new THREE.Color(0.75, 0.84, 1) },
      uGroundLight: { value: new THREE.Color(0.2, 0.24, 0.17) },
      uNight: { value: 0 },
      uRain: { value: 0 },
      uFoliageQuality: { value: 1 },
    };
    shader.uniforms.uSunDir = f.uSunDir;
    shader.uniforms.uSunColor = f.uSunColor;
    shader.uniforms.uHemisphere = f.uHemisphere;
    shader.uniforms.uGroundLight = f.uGroundLight;
    shader.uniforms.uNight = f.uNight;
    shader.uniforms.uRain = f.uRain;
    shader.uniforms.uFoliageQuality = f.uFoliageQuality;
    shader.vertexShader = `uniform vec3 uDecodeOffset;\nuniform vec3 uDecodeScale;\n${shader.vertexShader}`;
    const foliageAttr = shader.vertexShader.includes("attribute float foliage;") ? "" : "attribute float foliage; ";
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", `#include <common>\nattribute vec3 positionOther, normalOther; attribute vec2 uvOther; ${foliageAttr}varying float vFoliage; varying vec3 vTree; varying float vTreeYear; varying vec3 vTreeNormalW; varying vec3 vTreeWorldPos;`)
      .replace("#include <uv_vertex>", `#include <uv_vertex>
        float uvVariety = step(0.5, fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898,78.233))) * 43758.5453));
        #ifdef USE_MAP
          vMapUv = mix(uv, uvOther, uvVariety);
        #endif`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
        float shapeVariety = step(0.5, fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898,78.233))) * 43758.5453));
        vec3 posA = position * uDecodeScale + uDecodeOffset;
        vec3 posB = positionOther * uDecodeScale + uDecodeOffset;
        transformed = mix(posA, posB, shapeVariety); vTree = transformed; vFoliage = foliage; vTreeYear = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898,78.233))) * 43758.5453);`);
    // the shadow pass declares no normal, and has no light to use one for
    if (!depth) {
      shader.vertexShader = shader.vertexShader
        .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
        float variety = step(0.5, fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898,78.233))) * 43758.5453));
        objectNormal = mix(normal, normalOther, variety);
        #ifdef USE_INSTANCING
          vec3 softened = normalize(mix(objectNormal, vec3(0.0, 1.0, 0.0), 0.22 * foliage));
          objectNormal = softened;
        #endif`)
        .replace("#include <project_vertex>", `#include <project_vertex>
        vTreeNormalW = normalize(mat3(modelMatrix * instanceMatrix) * objectNormal);
        vTreeWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;`);
    }
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
uniform float uSeason;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uHemisphere;
uniform vec3 uGroundLight;
uniform float uNight;
uniform float uRain;
uniform float uFoliageQuality;
varying float vFoliage; varying vec3 vTree; varying float vTreeYear; varying vec3 vTreeNormalW; varying vec3 vTreeWorldPos;`)
      .replace("#include <alphatest_fragment>", `#include <alphatest_fragment>
        ${!pine ? "if (uSeason > 2.5 && vFoliage > 0.5) discard;" : ""}`);
    if (!depth) shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\n" + SPRING_LEAVES + FOLIAGE_LIGHT_GLSL).replace("#include <color_fragment>", `#include <color_fragment>
      if (vFoliage > 0.5) {
        vec3 leafTint = vec3(0.58, 0.74, 0.42);
        if (uSeason < 0.5) {
          leafTint = vec3(0.70, 0.92, 0.42);
        }
        ${!pine ? "" : "if (uSeason > 2.5) leafTint = vec3(0.82,0.9,0.94);"}
        float crown = clamp(vTree.y / 7.0, 0.0, 1.0);
        float occlusion = foliageOcclusion(vTree.y);
        diffuseColor.rgb *= leafTint * (0.65 + 0.35 * crown);
        if (uSeason < 0.5) diffuseColor.rgb = springLeaves(diffuseColor.rgb, vTreeYear, fract(sin(dot(floor(vTree.xz*6.0),vec2(13.1,7.7)))*437.5), ${pine ? "false" : "true"});
        ${!pine ? `if (uSeason > 1.5 && uSeason < 2.5 && vTreeYear >= 0.15) {
          float leafLight = dot(diffuseColor.rgb, vec3(0.2126,0.7152,0.0722));
          float leafPatch = fract(sin(dot(floor(vTree.xz*0.7),vec2(13.1,7.7)))*437.5);
          vec3 autumn = leafPatch < 0.15 ? vec3(0.3,0.48,0.06) : leafPatch < 0.4 ? vec3(1.0,0.65,0.025) : leafPatch < 0.72 ? vec3(1.0,0.24,0.015) : vec3(0.8,0.035,0.008);
          diffuseColor.rgb = autumn * (0.65 + leafLight * 2.5);
        }` : ""}
        ${pine ? "if (uSeason > 2.5) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.85,0.9,0.94),0.65);" : ""}
        diffuseColor.rgb *= mix(0.75, 1.0, occlusion);
      }
      diffuseColor.rgb *= foliageWet(uRain);`).replace("#include <lights_fragment_end>", `#include <lights_fragment_end>
      foliageShade(reflectedLight.directDiffuse, reflectedLight.indirectDiffuse, diffuseColor.rgb, uSunColor, normalize(uSunDir),
        normalize(vTreeNormalW), normalize(cameraPosition - vTreeWorldPos), step(0.5, vFoliage), foliageOcclusion(vTree.y), uNight, uRain, uFoliageQuality);`);
  };
}
