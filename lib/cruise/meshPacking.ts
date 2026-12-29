import {
  BufferAttribute,
  BufferGeometry,
  Int16BufferAttribute,
  MeshDepthMaterial,
  RGBADepthPacking,
  Uint8BufferAttribute,
  Vector3,
  type Material,
} from "three";

export interface DecodeUniform {
  scale: [number, number, number];
  offset: [number, number, number];
}

export interface PackStats {
  name: string;
  kind: "position" | "normal" | "color" | "uv";
  before: number;
  after: number;
  packed: boolean;
  maxError: number;
}

const MAX_I16 = 32767;
const MAX_U16 = 65535;

function finite(v: number): boolean {
  return Number.isFinite(v);
}

export function signed16Range(values: ArrayLike<number>, itemSize: number, count: number) {
  const min = Array.from({ length: itemSize }, () => Infinity);
  const max = Array.from({ length: itemSize }, () => -Infinity);
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < itemSize; k++) {
      const v = Number(values[i * itemSize + k]);
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  for (let k = 0; k < itemSize; k++) {
    if (!finite(min[k])) min[k] = 0;
    if (!finite(max[k])) max[k] = 0;
  }
  return { min, max };
}

export function quantizePositions(source: Float32Array, itemSize: number, count: number) {
  const { min, max } = signed16Range(source, itemSize, count);
  const offset = min.map((v, i) => (v + max[i]) * 0.5) as [number, number, number];
  const extent = min.map((v, i) => Math.max(Math.abs(max[i] - offset[i]), Math.abs(offset[i] - v), 1e-6));
  const scale = extent as [number, number, number];
  const out = new Int16Array(count * itemSize);
  let maxError = 0;
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < itemSize; k++) {
      const normalized = (source[i * itemSize + k] - offset[k]) / (scale[k] || 1);
      const q = Math.max(-MAX_I16, Math.min(MAX_I16, Math.round(normalized * MAX_I16)));
      out[i * itemSize + k] = q;
      const decoded = offset[k] + (q / MAX_I16) * scale[k];
      const err = Math.abs(decoded - source[i * itemSize + k]);
      if (err > maxError) maxError = err;
    }
  }
  return { array: out, decode: { scale, offset } as DecodeUniform, maxError };
}

export function quantizePositionsFixedStep(source: Float32Array, itemSize: number, count: number, step: number[]): { array: Int16Array; decode: DecodeUniform; maxError: number } | null {
  const scale = step.map((s) => s * MAX_I16) as [number, number, number];
  const offset: [number, number, number] = [0, 0, 0];
  const out = new Int16Array(count * itemSize);
  let maxError = 0;
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < itemSize; k++) {
      const v = source[i * itemSize + k];
      const q = Math.round(v / (step[k] || 1));
      if (q < -MAX_I16 || q > MAX_I16) return null;
      out[i * itemSize + k] = q;
      const decoded = q * step[k];
      const err = Math.abs(decoded - v);
      if (err > maxError) maxError = err;
    }
  }
  return { array: out, decode: { scale, offset }, maxError };
}

export function quantizePositionsAligned(source: Float32Array, itemSize: number, count: number, step: number[], origin: number[]): { array: Int16Array; decode: DecodeUniform; maxError: number } | null {
  const scale = step.map((s) => s * MAX_I16) as [number, number, number];
  const offset = step.map((s, k) => Math.round((origin[k] ?? 0) / (s || 1)) * (s || 1) - (origin[k] ?? 0)) as [number, number, number];
  const out = new Int16Array(count * itemSize);
  let maxError = 0;
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < itemSize; k++) {
      const v = source[i * itemSize + k];
      const q = Math.round((v - offset[k]) / (step[k] || 1));
      if (q < -MAX_I16 || q > MAX_I16) return null;
      out[i * itemSize + k] = q;
      const decoded = offset[k] + q * (step[k] || 1);
      const err = Math.abs(decoded - v);
      if (err > maxError) maxError = err;
    }
  }
  return { array: out, decode: { scale, offset }, maxError };
}

export function dequantizePositions(packed: Int16Array, decode: DecodeUniform, itemSize: number, count: number): Float32Array {
  const out = new Float32Array(count * itemSize);
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < itemSize; k++) out[i * itemSize + k] = decode.offset[k] + (packed[i * itemSize + k] / MAX_I16) * decode.scale[k];
  }
  return out;
}

export function quantizeNormals(source: Float32Array, itemSize: number, count: number) {
  const out = new Int16Array(count * itemSize);
  let maxAngle = 0;
  const tmp = [0, 0, 0];
  for (let i = 0; i < count; i++) {
    const base = i * itemSize;
    let len = 0;
    for (let k = 0; k < itemSize; k++) len += source[base + k] * source[base + k];
    len = Math.sqrt(len) || 1;
    for (let k = 0; k < itemSize; k++) {
      const n = source[base + k] / len;
      tmp[k] = n;
      out[base + k] = Math.max(-MAX_I16, Math.min(MAX_I16, Math.round(n * MAX_I16)));
    }
    let dl = 0;
    for (let k = 0; k < itemSize; k++) {
      const v = out[base + k] / MAX_I16;
      dl += v * v;
    }
    dl = Math.sqrt(dl) || 1;
    let dot = 0;
    for (let k = 0; k < itemSize; k++) dot += tmp[k] * ((out[base + k] / MAX_I16) / dl);
    dot = Math.max(-1, Math.min(1, dot));
    const angle = Math.acos(dot);
    if (angle > maxAngle) maxAngle = angle;
  }
  return { array: out, maxAngle };
}

export function dequantizeNormals(packed: Int16Array, itemSize: number, count: number): Float32Array {
  const out = new Float32Array(count * itemSize);
  for (let i = 0; i < count * itemSize; i++) out[i] = packed[i] / MAX_I16;
  return out;
}

export function quantizeUnitColors(source: Float32Array, itemSize: number, count: number) {
  const out = new Uint8Array(count * itemSize);
  let maxError = 0;
  for (let i = 0; i < count * itemSize; i++) {
    const v = source[i];
    if (v < -0.001 || v > 1.001) return null;
    const q = Math.max(0, Math.min(255, Math.round(v * 255)));
    out[i] = q;
    const err = Math.abs(q / 255 - v);
    if (err > maxError) maxError = err;
  }
  return { array: out, maxError };
}

export function dequantizeColors(packed: Uint8Array): Float32Array {
  const out = new Float32Array(packed.length);
  for (let i = 0; i < packed.length; i++) out[i] = packed[i] / 255;
  return out;
}

export function quantizeUvs(source: Float32Array, itemSize: number, count: number) {
  const { min, max } = signed16Range(source, itemSize, count);
  const offset = min.slice();
  const scale = min.map((v, i) => Math.max(max[i] - v, 1e-6));
  const out = new Uint16Array(count * itemSize);
  let maxError = 0;
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < itemSize; k++) {
      const n = (source[i * itemSize + k] - offset[k]) / scale[k];
      const q = Math.max(0, Math.min(MAX_U16, Math.round(n * MAX_U16)));
      out[i * itemSize + k] = q;
      const decoded = offset[k] + (q / MAX_U16) * scale[k];
      const err = Math.abs(decoded - source[i * itemSize + k]);
      if (err > maxError) maxError = err;
    }
  }
  return { array: out, scale, offset, maxError };
}

export function dequantizeUvs(packed: Uint16Array, scale: number[], offset: number[], itemSize: number, count: number): Float32Array {
  const out = new Float32Array(count * itemSize);
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < itemSize; k++) out[i * itemSize + k] = offset[k] + (packed[i * itemSize + k] / MAX_U16) * scale[k];
  }
  return out;
}

export function measureAttributeBytes(geometry: BufferGeometry): number {
  let total = 0;
  for (const name in geometry.attributes) {
    const attr = geometry.attributes[name] as BufferAttribute;
    const array = attr.array as ArrayLike<number> & { BYTES_PER_ELEMENT?: number };
    if (array?.BYTES_PER_ELEMENT) total += array.BYTES_PER_ELEMENT * array.length;
  }
  const index = geometry.index;
  const iArray = index?.array as (ArrayLike<number> & { BYTES_PER_ELEMENT?: number }) | undefined;
  if (iArray?.BYTES_PER_ELEMENT) total += iArray.BYTES_PER_ELEMENT * iArray.length;
  return total;
}

export function geometryByteReport(geometry: BufferGeometry) {
  const attrs: Record<string, number> = {};
  for (const name in geometry.attributes) {
    const attr = geometry.attributes[name] as BufferAttribute;
    const array = attr.array as ArrayLike<number> & { BYTES_PER_ELEMENT?: number };
    attrs[name] = (array?.BYTES_PER_ELEMENT ?? 0) * (array?.length ?? 0);
  }
  const index = geometry.index;
  const iArray = index?.array as (ArrayLike<number> & { BYTES_PER_ELEMENT?: number }) | undefined;
  return { total: measureAttributeBytes(geometry), attrs, index: (iArray?.BYTES_PER_ELEMENT ?? 0) * (iArray?.length ?? 0) };
}

export interface DecodeState {
  offset: Vector3;
  scale: Vector3;
}

const decodeState = new WeakMap<Material, DecodeState>();

export function installDecodeMaterial(material: Material): DecodeState {
  let state = decodeState.get(material);
  if (state) return state;
  state = { offset: new Vector3(0, 0, 0), scale: new Vector3(1, 1, 1) };
  decodeState.set(material, state);
  const prev = material.onBeforeCompile.bind(material);
  material.onBeforeCompile = (shader, renderer) => {
    prev(shader, renderer);
    shader.uniforms.uDecodeOffset = { value: state.offset };
    shader.uniforms.uDecodeScale = { value: state.scale };
    shader.vertexShader = `uniform vec3 uDecodeOffset;\nuniform vec3 uDecodeScale;\n${shader.vertexShader}`;
    shader.vertexShader = shader.vertexShader.replace(
      "#include <begin_vertex>",
      `#include <begin_vertex>
transformed = transformed * uDecodeScale + uDecodeOffset;`,
    );
    (material.userData as Record<string, unknown>).decodeUniforms = shader.uniforms;
  };
  material.needsUpdate = true;
  return state;
}

export function getDecodeState(material: Material): DecodeState | undefined {
  return decodeState.get(material) ?? (material.userData.decodeState as DecodeState | undefined);
}

export function registerDecodeState(material: Material, state: DecodeState): void {
  decodeState.set(material, state);
}

export function syncMeshDecode(mesh: { geometry: BufferGeometry; material: Material | Material[] }, material?: Material): void {
  const mat = material ?? (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material);
  if (!mat) return;
  const state = getDecodeState(mat);
  if (!state) return;
  const decode = (mesh.geometry.userData.meshDecode as DecodeUniform | undefined) ?? null;
  if (decode) {
    state.offset.set(decode.offset[0], decode.offset[1], decode.offset[2]);
    state.scale.set(decode.scale[0], decode.scale[1], decode.scale[2]);
  } else {
    state.offset.set(0, 0, 0);
    state.scale.set(1, 1, 1);
  }
}

export function attachDecode(mesh: { onBeforeRender: unknown; geometry: BufferGeometry; material: Material | Material[] }): void {
  (mesh as { onBeforeRender: (...args: unknown[]) => void }).onBeforeRender = (...args: unknown[]) => {
    const mat = args[4] as Material;
    syncMeshDecode(mesh as { geometry: BufferGeometry; material: Material | Material[] }, mat);
  };
}

export function packBufferGeometry(geometry: BufferGeometry, options?: { maxPositionError?: number; maxNormalAngle?: number; maxUvError?: number }): PackStats[] {
  const stats: PackStats[] = [];
  const posAttr = geometry.attributes.position as BufferAttribute | undefined;
  if (!posAttr || !(posAttr.array instanceof Float32Array)) return stats;
  if ((geometry as unknown as { morphAttributes?: Record<string, unknown[]> }).morphAttributes?.position?.length) return stats;
  if (geometry.attributes.skinIndex || geometry.attributes.skinWeight) return stats;
  const vertexCount = posAttr.count;
  const beforeTotal = measureAttributeBytes(geometry);
  const beforePos = posAttr.array.byteLength;
  const posPacked = packedPositionsAttribute(posAttr.array as Float32Array, vertexCount);
  if (options?.maxPositionError !== undefined && posPacked.maxError > options.maxPositionError) {
    stats.push({ name: "position", kind: "position", before: beforePos, after: beforePos, packed: false, maxError: posPacked.maxError });
    return stats;
  }
  (geometry.userData as Record<string, unknown>).originalPositionBytes = beforePos;
  geometry.setAttribute("position", posPacked.attr);
  geometry.userData.meshDecode = posPacked.decode;
  stats.push({ name: "position", kind: "position", before: beforePos, after: posPacked.attr.array.byteLength, packed: true, maxError: posPacked.maxError });

  const norAttr = geometry.attributes.normal as BufferAttribute | undefined;
  if (norAttr?.array instanceof Float32Array) {
    const norPacked = packedNormalsAttribute(norAttr.array as Float32Array, vertexCount);
    const maxAngle = options?.maxNormalAngle ?? Infinity;
    if (norPacked.maxError <= maxAngle) {
      geometry.setAttribute("normal", norPacked.attr);
      stats.push({ name: "normal", kind: "normal", before: norAttr.array.byteLength, after: norPacked.attr.array.byteLength, packed: true, maxError: norPacked.maxError });
    } else {
      stats.push({ name: "normal", kind: "normal", before: norAttr.array.byteLength, after: norAttr.array.byteLength, packed: false, maxError: norPacked.maxError });
    }
  }

  const colAttr = geometry.attributes.color as BufferAttribute | undefined;
  if (colAttr?.array instanceof Float32Array) {
    const colPacked = packedColorsAttribute(colAttr.array as Float32Array, vertexCount);
    if (colPacked) {
      geometry.setAttribute("color", colPacked.attr);
      stats.push({ name: "color", kind: "color", before: colAttr.array.byteLength, after: colPacked.attr.array.byteLength, packed: true, maxError: colPacked.maxError });
    }
  }

  const uvAttr = geometry.attributes.uv as BufferAttribute | undefined;
  if (uvAttr?.array instanceof Float32Array) {
    const packedUv = quantizeUvs(uvAttr.array as Float32Array, uvAttr.itemSize, vertexCount);
    const maxUvError = options?.maxUvError ?? Infinity;
    if (packedUv.maxError <= maxUvError) {
      // store UV decode on geometry; materials need UV decode to use this. Keep float when no decode path.
      // To be safe, only pack if caller opted in via very loose default? We keep float here.
      // (UV decode requires shader injection.)
      stats.push({ name: "uv", kind: "uv", before: uvAttr.array.byteLength, after: uvAttr.array.byteLength, packed: false, maxError: packedUv.maxError });
    }
  }
  if (stats.some((s) => s.packed)) {
    (geometry.userData as Record<string, unknown>).originalAttributeBytes = beforeTotal;
    (geometry.userData as Record<string, unknown>).packedAttributeBytes = measureAttributeBytes(geometry);
  }
  return stats;
}

function installDecodeForMesh(mesh: import("three").Mesh, geom: BufferGeometry): void {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  for (const m of mats) if (m) installDecodeMaterial(m as Material);
  const depth = (mesh as unknown as { customDepthMaterial?: Material }).customDepthMaterial;
  if (depth) installDecodeMaterial(depth);
  const dist = (mesh as unknown as { customDistanceMaterial?: Material }).customDistanceMaterial;
  if (dist) installDecodeMaterial(dist);
  if (mesh.castShadow && !depth) {
    const src = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as (Material & { alphaTest?: number; map?: unknown; alphaMap?: unknown; side?: unknown }) | null;
    const dm = new MeshDepthMaterial({ depthPacking: RGBADepthPacking });
    if (src?.alphaTest) dm.alphaTest = src.alphaTest;
    if (src?.map) (dm as unknown as { map: unknown }).map = src.map;
    if (src?.alphaMap) (dm as unknown as { alphaMap: unknown }).alphaMap = src.alphaMap;
    if (src?.side !== undefined) (dm as unknown as { side: unknown }).side = src.side;
    installDecodeMaterial(dm);
    (mesh as unknown as { customDepthMaterial: Material }).customDepthMaterial = dm;
  }
  if (mesh.castShadow && !dist) {
    // distance material used by point-light shadows; keep default when not present
  }
  (mesh as unknown as { onBeforeRender: (...args: unknown[]) => void }).onBeforeRender = (...args: unknown[]) => {
    const mat = args[4] as Material;
    syncMeshDecode({ geometry: geom, material: mesh.material as Material | Material[] }, mat);
    const d = (mesh as unknown as { customDepthMaterial?: Material }).customDepthMaterial;
    if (d) syncMeshDecode({ geometry: geom, material: d }, d);
    const dm2 = (mesh as unknown as { customDistanceMaterial?: Material }).customDistanceMaterial;
    if (dm2) syncMeshDecode({ geometry: geom, material: dm2 }, dm2);
  };
}

export function packRigidObject(root: import("three").Object3D, options?: { maxPositionError?: number; maxNormalAngle?: number; maxUvError?: number }): { before: number; after: number; packed: number; skipped: number } {
  const seen = new Set<BufferGeometry>();
  let before = 0;
  let after = 0;
  let packed = 0;
  let skipped = 0;
  root.traverse((obj) => {
    const mesh = obj as import("three").Mesh;
    if (!(mesh as unknown as { isMesh?: boolean }).isMesh) return;
    const geom = mesh.geometry as BufferGeometry | undefined;
    if (!geom) return;
    const hasSkin = Boolean((mesh as unknown as { isSkinnedMesh?: boolean }).isSkinnedMesh || geom.attributes.skinIndex || geom.attributes.skinWeight);
    const hasMorph = Boolean((geom.morphAttributes?.position?.length ?? 0) > 0 || (geom.morphAttributes?.normal?.length ?? 0) > 0);
    const hasTangents = Boolean(geom.attributes.tangent);
    const pos = geom.attributes.position as BufferAttribute | undefined;
    const existingCompressed = Boolean(pos && !(pos.array instanceof Float32Array));
    if (hasSkin || hasMorph || hasTangents) { skipped++; return; }
    if (existingCompressed) {
      if ((geom.userData as Record<string, unknown>).meshDecode) installDecodeForMesh(mesh, geom);
      else skipped++;
      return;
    }
    if (!seen.has(geom)) {
      seen.add(geom);
      const b = measureAttributeBytes(geom);
      const stats = packBufferGeometry(geom, options);
      const a = measureAttributeBytes(geom);
      before += b;
      after += a;
      if (stats.some((s) => s.packed)) packed++;
      else skipped++;
    }
    if ((geom.userData as Record<string, unknown>).meshDecode) installDecodeForMesh(mesh, geom);
  });
  return { before, after, packed, skipped };
}

export function packedPositionsAttribute(source: Float32Array, count: number): { attr: Int16BufferAttribute; decode: DecodeUniform; maxError: number } {
  const { array, decode, maxError } = quantizePositions(source, 3, count);
  const attr = new Int16BufferAttribute(array, 3, true);
  attr.setUsage(35048);
  return { attr, decode, maxError };
}

export function packedNormalsAttribute(source: Float32Array, count: number): { attr: Int16BufferAttribute; maxError: number } {
  const { array, maxAngle } = quantizeNormals(source, 3, count);
  const attr = new Int16BufferAttribute(array, 3, true);
  attr.setUsage(35048);
  return { attr, maxError: maxAngle };
}

export function packedColorsAttribute(source: Float32Array, count: number): { attr: Uint8BufferAttribute; maxError: number } | null {
  const packed = quantizeUnitColors(source, 3, count);
  if (!packed) return null;
  const attr = new Uint8BufferAttribute(packed.array, 3, true);
  attr.setUsage(35048);
  return { attr, maxError: packed.maxError };
}
