import * as THREE from "three";
import { uploadUsed } from "../../lib/cruise/uploadRange";

/** Storage stays fixed. Attribute counts limit normal generation and bounds to live vertices. */
export function streamGeometry(vertices: number, fields: Record<string, number>, indices = 0): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  for (const name in fields) {
    const size = fields[name];
    geo.setAttribute(name, new THREE.BufferAttribute(new Float32Array(vertices * size), size).setUsage(THREE.DynamicDrawUsage));
  }
  if (indices) geo.setIndex(new THREE.BufferAttribute(new Uint16Array(indices), 1));
  geo.setDrawRange(0, 0);
  return geo;
}

function activate(attr: THREE.BufferAttribute, count: number): void {
  if (count * attr.itemSize > attr.array.length) throw new RangeError("Stream capacity exceeded");
  (attr as { count: number }).count = count;
  uploadUsed(attr, count);
}

export function publishGeometry(geo: THREE.BufferGeometry, vertices: number, indices = 0): void {
  for (const name in geo.attributes) activate(geo.attributes[name] as THREE.BufferAttribute, vertices);
  if (geo.index) activate(geo.index, indices);
  geo.setDrawRange(0, geo.index ? indices : vertices);
  if (geo.attributes.normal && vertices) geo.computeVertexNormals();
  if (geo.boundingBox) geo.computeBoundingBox();
  geo.computeBoundingSphere();
}

export function publishTriangles(mesh: THREE.Mesh, pos: number[], uv?: number[]): void {
  mesh.geometry.attributes.position.array.set(pos);
  if (uv) mesh.geometry.attributes.uv.array.set(uv);
  publishGeometry(mesh.geometry, pos.length / 3);
}

export function publishInstances(mesh: THREE.InstancedMesh): void {
  uploadUsed(mesh.instanceMatrix, mesh.count);
  if (mesh.instanceColor) uploadUsed(mesh.instanceColor, mesh.count);
  mesh.computeBoundingSphere();
}
