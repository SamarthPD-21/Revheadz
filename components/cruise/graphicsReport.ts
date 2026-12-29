import * as THREE from "three";
import type { GraphicsDiagnostics } from "../../lib/cruise/graphicsDiagnostics";
import { measureAttributeBytes } from "../../lib/cruise/meshPacking";

function trianglesOf(mesh: THREE.Mesh, instances: number): number {
  const g = mesh.geometry as THREE.BufferGeometry;
  return instances * ((g.index ? g.index.count : (g.attributes.position?.count ?? 0)) / 3);
}

/** ?debug only: what is actually drawn (buffer size, samples, shadow map) and a fingerprint of the scenery. */
export function graphicsReport(
  renderer: THREE.WebGLRenderer,
  root: THREE.Object3D,
  targets: readonly { samples: number }[],
  diagnostics?: GraphicsDiagnostics,
  camera?: THREE.Camera,
) {
  const buffer = renderer.getDrawingBufferSize(new THREE.Vector2());
  let objects = 0;
  let instances = 0;
  let triangles = 0;
  let shadowMap = 0;
  let shadowCasters = 0;
  const plants = { near: 0, distant: 0 };
  const residentPlants = { near: 0, distant: 0 };
  const submitted = { objects: 0, meshes: 0, instances: 0, triangles: 0 };
  const resident = { objects: 0, meshes: 0, instances: 0, triangles: 0 };
  let frustum: THREE.Frustum | null = null;
  if (camera) {
    frustum = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
  }
  const seenGeometries = new Set<THREE.BufferGeometry>();
  let totalGeometryBytes = 0;
  let eligibleOriginalBytes = 0;
  let eligiblePackedBytes = 0;
  let eligibleGeometryCount = 0;
  root.traverse((o) => {
    objects++;
    resident.objects++;
    const visible = o.visible && (!frustum || !(o instanceof THREE.Mesh) || frustum.intersectsObject(o));
    if (visible) submitted.objects++;
    if (o instanceof THREE.DirectionalLight && o.castShadow) shadowMap = Math.max(shadowMap, o.shadow.mapSize.x);
    if (o.castShadow) shadowCasters++;
    if (!(o instanceof THREE.Mesh)) return;
    const g = o.geometry as THREE.BufferGeometry;
    if (!seenGeometries.has(g)) {
      seenGeometries.add(g);
      const bytes = measureAttributeBytes(g);
      totalGeometryBytes += bytes;
      const original = g.userData.originalAttributeBytes as number | undefined;
      if (original !== undefined) {
        eligibleOriginalBytes += original;
        eligiblePackedBytes += bytes;
        eligibleGeometryCount++;
      }
    }
    const n = o instanceof THREE.InstancedMesh ? o.count : 1;
    const tris = trianglesOf(o, n);
    instances += n;
    triangles += tris;
    resident.meshes++;
    resident.instances += n;
    resident.triangles += tris;
    if (visible) {
      submitted.meshes++;
      submitted.instances += n;
      submitted.triangles += tris;
    }
    const lod = o.userData.plant as keyof typeof plants | undefined;
    if (lod) {
      residentPlants[lod] += n;
      if (visible) plants[lod] += n;
    }
  });
  const fingerprint = [objects, instances, Math.round(triangles)].reduce((h, v) => (Math.imul(h ^ v, 16777619) >>> 0), 2166136261).toString(16);
  if (diagnostics) {
    diagnostics.set("residentGeometry", resident.meshes);
    diagnostics.set("submittedGeometry", submitted.meshes);
    diagnostics.set("residentInstances", resident.instances);
    diagnostics.set("submittedInstances", submitted.instances);
    diagnostics.set("residentTriangles", Math.round(resident.triangles));
    diagnostics.set("submittedTriangles", Math.round(submitted.triangles));
    diagnostics.set("residentPlants", residentPlants.near + residentPlants.distant);
    diagnostics.set("submittedPlants", plants.near + plants.distant);
    diagnostics.set("shadowCasters", shadowCasters);
  }
  return {
    width: buffer.x,
    height: buffer.y,
    pixelRatio: renderer.getPixelRatio(),
    sceneSamples: targets.map((t) => t.samples),
    shadowMap,
    shadowCasters,
    objects,
    instances,
    triangles: Math.round(triangles),
    plants,
    residentPlants,
    submittedPlants: { ...plants },
    geometry: { resident, submitted },
    geometryBytes: {
      total: totalGeometryBytes,
      eligibleOriginal: eligibleOriginalBytes,
      eligiblePacked: eligiblePackedBytes,
      eligibleCount: eligibleGeometryCount,
      eligibleSaved: Math.max(0, eligibleOriginalBytes - eligiblePackedBytes),
      totalSavedRatio: eligibleOriginalBytes > 0 ? 1 - eligiblePackedBytes / eligibleOriginalBytes : 0,
    },
    ...(diagnostics ? { diagnostics: diagnostics.snapshot() } : {}),
    fingerprint,
  };
}
