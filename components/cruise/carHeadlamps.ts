import * as THREE from "three";
import { BLOOM_SIGNAL, emissiveSignal } from "./emissiveBloom";

export function headlampMaterial(): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({ name: "head_lamp", color: 0x9ea5aa, emissive: 0xfff6e8, emissiveIntensity: 0.6, roughness: 0.2, side: THREE.DoubleSide });
  emissiveSignal(material);
  return material;
}

export function fitHeadlamps(body: THREE.Group, head: THREE.MeshStandardMaterial, markers: THREE.Vector3[], length: number): THREE.ShaderMaterial | null {
  body.updateWorldMatrix(true, true);
  const inverse = body.matrixWorld.clone().invert();
  const bounds = [new THREE.Box3(), new THREE.Box3(), new THREE.Box3()];
  const first = new THREE.Vector3();
  const second = new THREE.Vector3();
  const third = new THREE.Vector3();
  const edge = new THREE.Vector3();
  const secondEdge = new THREE.Vector3();
  let projectedArea = 0;
  body.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    const geometry = object.geometry;
    const position = geometry.getAttribute("position");
    if (!position) return;
    const index = geometry.getIndex();
    const count = index?.count ?? position.count;
    const groups = Array.isArray(object.material) ? geometry.groups : [{ start: 0, count, materialIndex: 0 }];
    const transform = inverse.clone().multiply(object.matrixWorld);
    for (const group of groups) {
      if (materials[group.materialIndex ?? 0] !== head) continue;
      for (let offset = group.start; offset + 2 < Math.min(count, group.start + group.count); offset += 3) {
        first.fromBufferAttribute(position, index ? index.getX(offset) : offset).applyMatrix4(transform);
        second.fromBufferAttribute(position, index ? index.getX(offset + 1) : offset + 1).applyMatrix4(transform);
        third.fromBufferAttribute(position, index ? index.getX(offset + 2) : offset + 2).applyMatrix4(transform);
        if ((first.x + second.x + third.x) / 3 < length * 0.55) continue;
        const side = (first.z + second.z + third.z) / 3;
        const box = bounds[side < -0.19 ? 0 : side > 0.19 ? 1 : 2];
        box.expandByPoint(first).expandByPoint(second).expandByPoint(third);
        projectedArea += Math.abs(edge.subVectors(second, first).cross(secondEdge.subVectors(third, first)).x) / 2;
      }
    }
  });

  const centres = bounds.filter((box) => !box.isEmpty()).map((box) => box.getCenter(new THREE.Vector3()));
  if (!centres.length) {
    for (const side of [-1, 1, 0]) {
      const points = markers.filter((point) => side < 0 ? point.z < -0.19 : side > 0 ? point.z > 0.19 : Math.abs(point.z) <= 0.19);
      if (points.length) centres.push(points.reduce((sum, point) => sum.add(point), new THREE.Vector3()).divideScalar(points.length));
    }
  }
  if (!centres.length) return null;

  const lensGain = Math.min(0.13, 0.0015 / Math.max(0.001, projectedArea));
  // over whatever is already hooked in, so the lens keeps its glow mark
  const compile = head.onBeforeCompile;
  const key = head.customProgramCacheKey();
  head.onBeforeCompile = (shader, renderer) => {
    compile.call(head, shader, renderer);
    shader.uniforms.lensGain = { value: lensGain };
    shader.fragmentShader = "uniform float lensGain;\n" + shader.fragmentShader.replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\n totalEmissiveRadiance *= lensGain;");
  };
  head.customProgramCacheKey = () => `${key}:headlamp-lens`;
  head.needsUpdate = true;

  const material = new THREE.ShaderMaterial({
    uniforms: { lampPower: { get value() { return head.emissiveIntensity; } }, uBloomSignal: BLOOM_SIGNAL },
    vertexShader: "varying vec2 lampUv; void main() { lampUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: `
      uniform float lampPower, uBloomSignal;
      varying vec2 lampUv;
      void main() {
        float power = smoothstep(0.05, 1.0, lampPower);
        if (power < 0.001) discard;
        float edge = 1.0 - smoothstep(0.55, 1.0, length(lampUv * 2.0 - 1.0));
        gl_FragColor = vec4(vec3(1.0, 0.96, 0.87) * 2.2 * power * edge, 1.0 - uBloomSignal);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const radius = 0.035 * Math.sqrt(2 / centres.length);
  const circle = new THREE.CircleGeometry(radius, 20);
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const ray = new THREE.Raycaster();
  const normal = new THREE.Vector3();
  const vertex = new THREE.Vector3();
  const rotation = new THREE.Quaternion();
  const forward = new THREE.Vector3(0, 0, 1);
  const direction = new THREE.Vector3(-1, 0, 0).transformDirection(body.matrixWorld);
  for (const centre of centres) {
    const origin = body.localToWorld(new THREE.Vector3(length + 0.5, centre.y, centre.z));
    ray.set(origin, direction);
    const hit = ray.intersectObject(body, true)[0];
    normal.set(1, 0, 0);
    if (hit?.face) {
      centre.copy(hit.point).applyMatrix4(inverse);
      normal.copy(hit.face.normal).applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld)).transformDirection(inverse);
      if (normal.x < 0.25) normal.set(1, 0, 0);
    }
    centre.addScaledVector(normal, 0.008);
    rotation.setFromUnitVectors(forward, normal);
    const base = positions.length / 3;
    const points = circle.getAttribute("position");
    const uv = circle.getAttribute("uv");
    for (let offset = 0; offset < points.count; offset++) {
      vertex.fromBufferAttribute(points, offset).applyQuaternion(rotation).add(centre);
      positions.push(vertex.x, vertex.y, vertex.z);
      uvs.push(uv.getX(offset), uv.getY(offset));
    }
    for (const index of circle.getIndex()!.array) indices.push(base + index);
  }
  circle.dispose();
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  const cores = new THREE.Mesh(geometry, material);
  cores.name = "headlamp_projectors";
  cores.userData.projectedArea = projectedArea;
  cores.userData.lensGain = lensGain;
  cores.userData.radius = radius;
  body.add(cores);
  markers.splice(0, markers.length, ...centres);
  return material;
}
