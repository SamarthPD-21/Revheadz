import * as THREE from "three";
import pine from "./pine-mesh.json";
import broad from "./broad-mesh.json";
import bush from "./bush-mesh.json";
import { sceneryTexture, SPRING_LEAVES } from "./impostors";
import { packedNormalsAttribute, packedPositionsAttribute } from "../../lib/cruise/meshPacking";

export type Tree = "pine" | "broad" | "bush";
const meshes = { pine, broad, bush };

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
  return new THREE.MeshStandardMaterial({ map, alphaTest: 0.4, side: THREE.DoubleSide, roughness: 0.95, envMapIntensity: 0.3 });
}

/** Both silhouettes share a batch, texture and triangle count. */
export function treeShape(material: THREE.Material, season: { value: number }, pine: boolean, depth = false): void {
  const compile = material.onBeforeCompile;
  material.customProgramCacheKey = () => `tree:${pine}:${depth}`;
  const decodeUniforms = { uDecodeOffset: { value: new THREE.Vector3(0, 0, 0) }, uDecodeScale: { value: new THREE.Vector3(1, 1, 1) } };
  (material.userData as Record<string, unknown>).decodeUniforms = decodeUniforms;
  material.onBeforeCompile = (shader, renderer) => {
    compile.call(material, shader, renderer);
    shader.uniforms.uSeason = season;
    shader.uniforms.uDecodeOffset = decodeUniforms.uDecodeOffset;
    shader.uniforms.uDecodeScale = decodeUniforms.uDecodeScale;
    shader.vertexShader = `uniform vec3 uDecodeOffset;\nuniform vec3 uDecodeScale;\n${shader.vertexShader}`;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec3 positionOther, normalOther; attribute vec2 uvOther; attribute float foliage; varying float vFoliage; varying vec3 vTree; varying float vTreeYear;")
      .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
        float variety = step(0.5, fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898,78.233))) * 43758.5453));
        objectNormal = mix(normal, normalOther, variety);`)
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
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform float uSeason; varying float vFoliage; varying vec3 vTree; varying float vTreeYear;")
      .replace("#include <alphatest_fragment>", `#include <alphatest_fragment>
        ${!pine ? "if (uSeason > 2.5 && vFoliage > 0.5) discard;" : ""}`);
    if (!depth) shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\n" + SPRING_LEAVES).replace("#include <color_fragment>", `#include <color_fragment>
      if (vFoliage > 0.5) {
        vec3 leafTint = vec3(0.58, 0.74, 0.42);
        if (uSeason < 0.5) {
          leafTint = vec3(0.70, 0.92, 0.42);
        }
        ${!pine ? "" : "if (uSeason > 2.5) leafTint = vec3(0.82,0.9,0.94);"}
        diffuseColor.rgb *= leafTint * (0.65 + 0.35 * clamp(vTree.y / 7.0, 0.0, 1.0));
        if (uSeason < 0.5) diffuseColor.rgb = springLeaves(diffuseColor.rgb, vTreeYear, fract(sin(dot(floor(vTree.xz*6.0),vec2(13.1,7.7)))*437.5), ${pine ? "false" : "true"});
        ${!pine ? `if (uSeason > 1.5 && uSeason < 2.5 && vTreeYear >= 0.15) {
          float leafLight = dot(diffuseColor.rgb, vec3(0.2126,0.7152,0.0722));
          float leafPatch = fract(sin(dot(floor(vTree.xz*0.7),vec2(13.1,7.7)))*437.5);
          vec3 autumn = leafPatch < 0.15 ? vec3(0.3,0.48,0.06) : leafPatch < 0.4 ? vec3(1.0,0.65,0.025) : leafPatch < 0.72 ? vec3(1.0,0.24,0.015) : vec3(0.8,0.035,0.008);
          diffuseColor.rgb = autumn * (0.65 + leafLight * 2.5);
        }` : ""}
        ${pine ? "if (uSeason > 2.5) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.85,0.9,0.94),0.65);" : ""}
      }`);
  };
}
