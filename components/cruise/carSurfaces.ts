import * as THREE from "three";
import { classifySurface, type CarDetailPreset, type CarSurface } from "../../lib/cruise/carDetail";
import { vertex } from "./carCavity";
import type { CarModel } from "./carModel";

/**
 * Shared by every car material: flake, wheel, tread and cabin strengths, and the share of pixels
 * drawn by the two levels of detail. Only values change, so no preset needs its own programs.
 */
export const CAR_DETAIL_UNIFORM = { value: new THREE.Vector4() };
export const CAR_COVER_UNIFORM = { value: new THREE.Vector2(1, 1) };

/** `cover` fades the fine strengths out as the car is handed to its simplified geometry. */
export function setCarDetail(preset: CarDetailPreset, cover = 1): void {
  CAR_DETAIL_UNIFORM.value.set(preset.flakes * cover, preset.wheels * cover, preset.tread * cover, preset.cabin);
}

let detailMap: THREE.DataTexture | null = null;
/** Turning marks (red) and pad wear (green), read across a wheel's radius. */
export function carDetailMap(): THREE.DataTexture {
  if (detailMap) return detailMap;
  const size = 256;
  const data = new Uint8Array(size * 4);
  let seed = 9173;
  const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  let wear = 0.5;
  for (let i = 0; i < size; i++) {
    wear = Math.min(1, Math.max(0, wear + (rand() - 0.5) * 0.35));
    data[i * 4] = Math.round(rand() * 255);
    data[i * 4 + 1] = Math.round(wear * 255);
    data[i * 4 + 3] = 255;
  }
  detailMap = new THREE.DataTexture(data, size, 1, THREE.RGBAFormat);
  detailMap.wrapS = THREE.RepeatWrapping;
  detailMap.magFilter = THREE.LinearFilter;
  detailMap.minFilter = THREE.LinearMipmapLinearFilter;
  detailMap.generateMipmaps = true;
  detailMap.needsUpdate = true;
  return detailMap;
}

type Kind = "paint" | "tyre" | "rim" | "disc" | "glass" | "interior" | "plain";

const VERTEX_HEAD = "attribute float carLodClass; attribute vec4 hubPos; varying float vLodClass; varying vec3 vCarPos; varying vec4 vHub;\n";
const VERTEX_BODY = `#include <project_vertex>
vLodClass = carLodClass;
vHub = hubPos;
vCarPos = transformed * vec3(length(modelMatrix[0].xyz), length(modelMatrix[1].xyz), length(modelMatrix[2].xyz));`;

const FRAGMENT_HEAD = `uniform vec4 carDetail; uniform vec2 carCover; uniform sampler2D carMap;
varying float vLodClass; varying vec3 vCarPos; varying vec4 vHub;
float carFade(float size, float foot) { return 1.0 - smoothstep(0.25 * size, 0.75 * size, foot); }
vec3 carBump(vec3 at, vec3 n, float h) {
  vec3 sx = dFdx(at), sy = dFdy(at);
  vec3 r1 = cross(sy, n), r2 = cross(n, sx);
  float det = dot(sx, r1);
  vec3 grad = sign(det) * (dFdx(h) * r1 + dFdy(h) * r2);
  return normalize(abs(det) * n - grad);
}
`;

// Complementary screen-door cover: what one level leaves out, the other fills.
const DITHER = `#include <clipping_planes_fragment>
if (vLodClass > 0.5) {
  float carNoise = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (vLodClass < 1.5 ? carNoise >= carCover.x : vLodClass < 2.5 ? carNoise >= carCover.y : carNoise < carCover.y) discard;
}`;

const SNIPPETS: Record<Kind, [string, string][]> = {
  plain: [],
  paint: [["normal_fragment_maps", `
    if (carDetail.x > 0.0) {
      vec3 flakeAt = vCarPos * 190.0;
      vec3 flake = fract(sin(vec3(dot(floor(flakeAt), vec3(127.1, 311.7, 74.7)), dot(floor(flakeAt), vec3(269.5, 183.3, 246.1)),
        dot(floor(flakeAt), vec3(113.5, 271.9, 124.6)))) * 43758.5453) - 0.5;
      normal = normalize(normal + flake * 0.24 * carDetail.x * (1.0 - smoothstep(0.35, 1.0, length(fwidth(flakeAt)))));
    }`]],
  tyre: [["normal_fragment_maps", `
    {
      float rad = length(vHub.xy), rel = rad / max(vHub.w, 0.05);
      if (rad > 0.05) {
        float foot = length(fwidth(vHub.xyz));
        float turn = atan(vHub.y, vHub.x) * 0.15915494;
        float side = smoothstep(0.72, 0.75, rel) * (1.0 - smoothstep(0.93, 0.95, rel));
        float ridge = 1.0 - smoothstep(0.006, 0.014, min(abs(rel - 0.79), abs(rel - 0.91)));
        float letters = step(0.55, fract(turn * 34.0)) * step(abs(rel - 0.85), 0.025) * step(0.6, fract(turn * 2.0));
        float mark = side * (ridge + letters) * carFade(0.02, foot);
        float height = 0.0016 * mark;
        diffuseColor.rgb *= 1.0 + 0.35 * mark;
        if (carDetail.z > 0.0) {
          float crown = smoothstep(0.962, 0.975, rel);
          float groove = 1.0 - smoothstep(0.1, 0.2, abs(fract(vHub.z * 22.0) - 0.5));
          float sipe = 1.0 - smoothstep(0.06, 0.14, abs(fract(turn * 46.0 + abs(vHub.z) * 9.0) - 0.5));
          float cut = max(groove, sipe * 0.7) * crown * carFade(0.018, foot) * carDetail.z;
          height -= 0.004 * cut;
          diffuseColor.rgb *= 1.0 - 0.45 * min(cut, 1.0);
        }
        normal = carBump(-vViewPosition, normal, height);
      }
    }`]],
  rim: [["roughnessmap_fragment", `
    if (carDetail.y > 0.0 && length(vHub.xy) > 0.02) {
      float brush = texture2D(carMap, vec2(length(vHub.xy) * 2.6, 0.5)).r - 0.5;
      roughnessFactor = clamp(roughnessFactor + brush * 0.22 * carDetail.y, 0.08, 1.0);
      diffuseColor.rgb *= 1.0 + brush * 0.14 * carDetail.y;
    }`]],
  disc: [["roughnessmap_fragment", `
    if (carDetail.y > 0.0 && length(vHub.xy) > 0.02) {
      float rad = length(vHub.xy), rel = rad / max(vHub.w, 0.05);
      float wear = texture2D(carMap, vec2(rad * 3.1, 0.5)).g;
      float pad = smoothstep(0.2, 0.26, rel);
      roughnessFactor = mix(roughnessFactor, mix(0.22, 0.6, wear), pad * min(carDetail.y, 1.0));
      diffuseColor.rgb *= 1.0 + (wear - 0.5) * 0.5 * pad * carDetail.y;
      if (carDetail.z > 0.0) {
        float turn = atan(vHub.y, vHub.x) * 0.15915494;
        vec2 hole = vec2((fract(turn * 18.0 + rel * 2.0) - 0.5) * rad * 0.349, (rel - 0.43) * vHub.w);
        diffuseColor.rgb *= 1.0 - 0.7 * (1.0 - smoothstep(0.006, 0.01, length(hole))) * carFade(0.02, length(fwidth(vHub.xyz)));
      }
    }`]],
  glass: [["opaque_fragment:before", `
    #ifndef OPAQUE
      float glance = 0.04 + 0.96 * pow(1.0 - saturate(dot(normal, geometryViewDir)), 5.0);
      diffuseColor.a = saturate(diffuseColor.a + glance * 0.6 * (1.0 - diffuseColor.a));
    #endif`]],
  interior: [["aomap_fragment", `
    reflectedLight.indirectDiffuse *= 1.0 - 0.4 * carDetail.w;
    reflectedLight.indirectSpecular *= 1.0 - 0.55 * carDetail.w;
    reflectedLight.directDiffuse *= 1.0 - 0.25 * carDetail.w;
    reflectedLight.directSpecular *= 1.0 - 0.4 * carDetail.w;`]],
};

const dressed = new WeakSet<THREE.Material>();

function dress(m: THREE.MeshStandardMaterial, kind: Kind): void {
  if (dressed.has(m)) return;
  dressed.add(m);
  const compile = m.onBeforeCompile;
  const key = m.customProgramCacheKey();
  m.customProgramCacheKey = () => `${key}:car-${kind}`;
  m.onBeforeCompile = (shader, renderer) => {
    compile.call(m, shader, renderer);
    shader.uniforms.carDetail = CAR_DETAIL_UNIFORM;
    shader.uniforms.carCover = CAR_COVER_UNIFORM;
    shader.uniforms.carMap = { value: carDetailMap() };
    shader.vertexShader = VERTEX_HEAD + shader.vertexShader.replace("#include <project_vertex>", VERTEX_BODY);
    let fragment = shader.fragmentShader.replace("#include <clipping_planes_fragment>", DITHER);
    for (const [where, code] of SNIPPETS[kind]) {
      const [chunk, before] = where.split(":");
      const include = `#include <${chunk}>`;
      fragment = fragment.replace(include, before ? `${code}\n${include}` : `${include}\n${code}`);
    }
    shader.fragmentShader = FRAGMENT_HEAD + fragment;
  };
  m.needsUpdate = true;
}

export function surfaceOf(m: THREE.MeshStandardMaterial, mesh = ""): CarSurface {
  if (m.userData.carPaint === true) return "paint";
  if (m.userData.carPaint === false) return "atlas";
  return classifySurface({ name: m.name, mesh, map: Boolean(m.map), transparent: m.transparent, opacity: m.opacity });
}

function kindOf(surface: CarSurface, m: THREE.MeshStandardMaterial, mesh: string, inWheel: boolean): Kind {
  if (surface === "paint") return "paint";
  if (surface === "glass") return "glass";
  if (surface === "interior") return "interior";
  // procedural detail never goes over an author's own normal map or atlas
  if (m.normalMap || m.map) return "plain";
  if (!inWheel) return "plain";
  if (surface === "rubber") return "tyre";
  if (surface === "brake") return /caliper/i.test(`${m.name} ${mesh}`) ? "plain" : "disc";
  return surface === "metal" ? "rim" : "plain";
}

/** Each vertex of a wheel as the hub sees it (axle along z), with the wheel's radius. */
function markHub(rotor: THREE.Object3D, radius: number): void {
  rotor.updateWorldMatrix(true, true);
  const inverse = rotor.matrixWorld.clone().invert();
  const matrix = new THREE.Matrix4();
  const p = new THREE.Vector3();
  rotor.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || o.geometry.getAttribute("hubPos")) return;
    const count = o.geometry.getAttribute("position").count;
    const hub = new THREE.BufferAttribute(new Float32Array(count * 4), 4);
    matrix.multiplyMatrices(inverse, o.matrixWorld);
    for (let i = 0; i < count; i++) {
      vertex(o.geometry, i, p).applyMatrix4(matrix);
      hub.setXYZW(i, p.x, p.y, p.z, radius);
    }
    o.geometry.setAttribute("hubPos", hub);
  });
}

/** Fits every material of a car with its surface's finish. Call before the reflections attach. */
export function dressCar(car: CarModel): void {
  const inWheel = new Set<THREE.Object3D>();
  for (const { node, rotor, r } of car.wheels) {
    markHub(rotor, r);
    node.traverse((o) => inWheel.add(o));
  }
  car.root.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (!(m instanceof THREE.MeshStandardMaterial)) continue;
      dress(m, kindOf(surfaceOf(m, o.name), m, o.name, inWheel.has(o)));
    }
  });
}
