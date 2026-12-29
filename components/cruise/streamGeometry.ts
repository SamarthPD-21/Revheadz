import * as THREE from "three";
import { uploadUsed } from "../../lib/cruise/uploadRange";
import { measureAttributeBytes, packedColorsAttribute, packedNormalsAttribute, packedPositionsAttribute, quantizePositionsAligned, type DecodeUniform } from "../../lib/cruise/meshPacking";

export interface StreamPackOptions {
  pack?: boolean;
  maxPositionError?: number;
  maxNormalAngle?: number;
  positionStep?: [number, number, number];
  origin?: [number, number, number];
}

/** Storage stays fixed. Attribute counts limit normal generation and bounds to live vertices. */
export function streamGeometry(vertices: number, fields: Record<string, number>, indices = 0): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  (geo.userData as Record<string, unknown>).streamFields = { ...fields };
  (geo.userData as Record<string, unknown>).streamVertices = vertices;
  for (const name in fields) {
    const size = fields[name];
    geo.setAttribute(name, new THREE.BufferAttribute(new Float32Array(vertices * size), size).setUsage(THREE.DynamicDrawUsage));
  }
  if (indices) geo.setIndex(new THREE.BufferAttribute(new Uint16Array(indices), 1));
  geo.setDrawRange(0, 0);
  return geo;
}

export function restoreStreamGeometry(geo: THREE.BufferGeometry): void {
  const fields = geo.userData.streamFields as Record<string, number> | undefined;
  const vertices = geo.userData.streamVertices as number | undefined;
  if (fields && vertices) {
    for (const name in fields) {
      const attr = geo.attributes[name] as THREE.BufferAttribute | undefined;
      const size = fields[name];
      if (!attr || attr.array instanceof Float32Array) continue;
      geo.setAttribute(name, new THREE.BufferAttribute(new Float32Array(vertices * size), size).setUsage(THREE.DynamicDrawUsage));
    }
  } else {
    let restored = false;
    for (const name in geo.attributes) {
      const attr = geo.attributes[name] as THREE.BufferAttribute;
      if (attr.array instanceof Float32Array) continue;
      const count = attr.count || Math.floor(attr.array.length / attr.itemSize);
      geo.setAttribute(name, new THREE.BufferAttribute(new Float32Array(count * attr.itemSize), attr.itemSize).setUsage(THREE.DynamicDrawUsage));
      restored = true;
    }
    if (!restored && !fields) return;
  }
  geo.userData.meshDecode = { scale: [1, 1, 1], offset: [0, 0, 0] } satisfies DecodeUniform;
}

function activate(attr: THREE.BufferAttribute, count: number): void {
  if (count * attr.itemSize > attr.array.length) throw new RangeError("Stream capacity exceeded");
  (attr as { count: number }).count = count;
  uploadUsed(attr, count);
}

function computeBoundsFromPositions(geo: THREE.BufferGeometry, vertices: number): void {
  const pos = geo.attributes.position as THREE.BufferAttribute | undefined;
  if (!pos) { geo.computeBoundingSphere(); return; }
  const decode = geo.userData.meshDecode as DecodeUniform | undefined;
  const packedPos = decode && !(pos.array instanceof Float32Array);
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vertices; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    if (packedPos) {
      x = decode.offset[0] + x * decode.scale[0];
      y = decode.offset[1] + y * decode.scale[1];
      z = decode.offset[2] + z * decode.scale[2];
    }
    if (x < minX) minX = x; if (y < minY) minY = y; if (z < minZ) minZ = z;
    if (x > maxX) maxX = x; if (y > maxY) maxY = y; if (z > maxZ) maxZ = z;
  }
  if (!Number.isFinite(minX)) { minX = minY = minZ = maxX = maxY = maxZ = 0; }
  const box = geo.boundingBox ?? (geo.boundingBox = new THREE.Box3());
  box.min.set(minX, minY, minZ); box.max.set(maxX, maxY, maxZ);
  box.getBoundingSphere(geo.boundingSphere ?? (geo.boundingSphere = new THREE.Sphere()));
}

export function publishGeometry(geo: THREE.BufferGeometry, vertices: number, indices = 0, options?: StreamPackOptions): void {
  const fields = geo.userData.streamFields as Record<string, number> | undefined;
  if (fields) {
    for (const name in fields) {
      const attr = geo.attributes[name] as THREE.BufferAttribute | undefined;
      if (attr) activate(attr, vertices);
    }
  } else {
    for (const name in geo.attributes) activate(geo.attributes[name] as THREE.BufferAttribute, vertices);
  }
  if (geo.index) activate(geo.index, indices);
  geo.setDrawRange(0, geo.index ? indices : vertices);
  if (geo.attributes.normal && vertices && geo.attributes.position?.array instanceof Float32Array) geo.computeVertexNormals();
  computeBoundsFromPositions(geo, vertices);

  if (options?.pack && geo.attributes.position?.array instanceof Float32Array) {
    const beforeBytes = measureAttributeBytes(geo);
    const pos = geo.attributes.position.array as Float32Array;
    const aligned = options.positionStep && options.origin
      ? quantizePositionsAligned(pos, 3, vertices, options.positionStep, options.origin)
      : null;
    const fallback = aligned ? null : packedPositionsAttribute(pos, vertices);
    const posPacked = aligned
      ? { attr: new THREE.Int16BufferAttribute(aligned.array, 3, true), decode: aligned.decode, maxError: aligned.maxError }
      : fallback!;
    const maxPosErr = options.maxPositionError;
    const posOk = maxPosErr === undefined || posPacked.maxError <= maxPosErr;
    if (posOk) {
      geo.setAttribute("position", posPacked.attr);
      geo.userData.meshDecode = posPacked.decode;
      // the bounds were taken before rounding; maxError is per axis
      geo.boundingBox!.expandByScalar(posPacked.maxError);
      geo.boundingSphere!.radius += posPacked.maxError * Math.sqrt(3);
      (geo.userData as Record<string, unknown>).packedPositionError = posPacked.maxError;
      const nor = geo.attributes.normal?.array;
      if (nor instanceof Float32Array) {
        const norPacked = packedNormalsAttribute(nor, vertices);
        const maxNor = options.maxNormalAngle ?? Infinity;
        if (norPacked.maxError <= maxNor) {
          geo.setAttribute("normal", norPacked.attr);
          (geo.userData as Record<string, unknown>).packedNormalError = norPacked.maxError;
        } else {
          (geo.userData as Record<string, unknown>).packedNormalError = norPacked.maxError;
        }
      }
      const col = geo.attributes.color?.array;
      if (col instanceof Float32Array) {
        const colPacked = packedColorsAttribute(col, vertices);
        if (colPacked) geo.setAttribute("color", colPacked.attr);
      }
      (geo.userData as Record<string, unknown>).originalAttributeBytes = beforeBytes;
      (geo.userData as Record<string, unknown>).packedAttributeBytes = measureAttributeBytes(geo);
    } else {
      geo.userData.meshDecode = { scale: [1, 1, 1], offset: [0, 0, 0] } satisfies DecodeUniform;
      (geo.userData as Record<string, unknown>).packedPositionError = posPacked.maxError;
    }
  } else if (!options?.pack) {
    geo.userData.meshDecode = { scale: [1, 1, 1], offset: [0, 0, 0] } satisfies DecodeUniform;
  }
}

export function publishTriangles(mesh: THREE.Mesh, pos: number[], uv?: number[], options?: StreamPackOptions): void {
  mesh.geometry.attributes.position.array.set(pos);
  if (uv) mesh.geometry.attributes.uv.array.set(uv);
  publishGeometry(mesh.geometry, pos.length / 3, 0, options);
}

export function publishInstances(mesh: THREE.InstancedMesh): void {
  uploadUsed(mesh.instanceMatrix, mesh.count);
  if (mesh.instanceColor) uploadUsed(mesh.instanceColor, mesh.count);
  mesh.computeBoundingSphere();
}
