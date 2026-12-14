import * as THREE from "three";
import pine from "./pine-mesh.json";
import broad from "./broad-mesh.json";
import bush from "./bush-mesh.json";
import { sceneryTexture, SPRING_LEAVES } from "./impostors";

export type Tree = "pine" | "broad" | "bush";
const meshes = { pine, broad, bush };

export function treeGeometry(kind: Tree): THREE.BufferGeometry {
  const [first, second] = meshes[kind];
  const g = new THREE.BufferGeometry();
  for (const [key, size] of [["position", 3], ["normal", 3], ["uv", 2], ["foliage", 1]] as const) {
    g.setAttribute(key, new THREE.Float32BufferAttribute(first[key], size));
    if (key !== "foliage") g.setAttribute(`${key}Other`, new THREE.Float32BufferAttribute(second[key], size));
  }
  // Leave four texels at either edge of each leaf tile so filtering can't pull in opaque bark.
  const inset = 4 / 512;
  for (const [variant, key] of ["uv", "uvOther"].entries()) {
    const uv = g.getAttribute(key);
    const start = 0.5 + variant * 0.25;
    for (let i = 0; i < uv.count; i++) {
      if (first.foliage[i]) uv.setX(i, THREE.MathUtils.clamp(uv.getX(i), start + inset, start + 0.25 - inset));
    }
  }
  g.setIndex(first.index);
  return g;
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
  material.onBeforeCompile = (shader, renderer) => {
    compile.call(material, shader, renderer);
    shader.uniforms.uSeason = season;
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
        transformed = mix(position, positionOther, shapeVariety); vTree = transformed; vFoliage = foliage; vTreeYear = fract(sin(dot(instanceMatrix[3].xz, vec2(12.9898,78.233))) * 43758.5453);`);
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
