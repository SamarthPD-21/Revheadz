import * as THREE from "three";

/** ?debug only: what is actually drawn (buffer size, samples, shadow map) and a fingerprint of the scenery. */
export function graphicsReport(renderer: THREE.WebGLRenderer, root: THREE.Object3D, targets: readonly { samples: number }[]) {
  const buffer = renderer.getDrawingBufferSize(new THREE.Vector2());
  let objects = 0;
  let instances = 0;
  let triangles = 0;
  let shadowMap = 0;
  const plants = { near: 0, distant: 0 };
  root.traverse((o) => {
    objects++;
    if (o instanceof THREE.DirectionalLight && o.castShadow) shadowMap = Math.max(shadowMap, o.shadow.mapSize.x);
    if (!(o instanceof THREE.Mesh)) return;
    const n = o instanceof THREE.InstancedMesh ? o.count : 1;
    const g = o.geometry as THREE.BufferGeometry;
    instances += n;
    const lod = o.userData.plant as keyof typeof plants | undefined;
    if (lod && o.visible) plants[lod] += n;
    triangles += n * ((g.index ? g.index.count : (g.attributes.position?.count ?? 0)) / 3);
  });
  const fingerprint = [objects, instances, Math.round(triangles)].reduce((h, v) => (Math.imul(h ^ v, 16777619) >>> 0), 2166136261).toString(16);
  return {
    width: buffer.x,
    height: buffer.y,
    pixelRatio: renderer.getPixelRatio(),
    sceneSamples: targets.map((t) => t.samples),
    shadowMap,
    objects,
    instances,
    triangles: Math.round(triangles),
    plants,
    fingerprint,
  };
}
