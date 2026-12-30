import * as THREE from "three";
import { vertex } from "./carCavity";
import type { CarModel, CarWheel } from "./carModel";

const discMaterial = new THREE.MeshStandardMaterial({ name: "brake_disc", color: 0x77787f, metalness: 0.82, roughness: 0.36 });
const caliperMaterial = new THREE.MeshStandardMaterial({ name: "brake_caliper", color: 0xb3261e, metalness: 0.3, roughness: 0.38 });

/** Triangles of a spinning wheel as the radial and axial span each one sweeps. */
function sweeps(rotor: THREE.Object3D): Float32Array {
  rotor.updateWorldMatrix(true, true);
  const inverse = rotor.matrixWorld.clone().invert();
  const matrix = new THREE.Matrix4();
  const corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const out: number[] = [];
  rotor.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    matrix.multiplyMatrices(inverse, o.matrixWorld);
    const index = o.geometry.getIndex();
    const count = index?.count ?? o.geometry.getAttribute("position").count;
    for (let i = 0; i + 2 < count; i += 3) {
      for (let k = 0; k < 3; k++) vertex(o.geometry, index ? index.getX(i + k) : i + k, corners[k]).applyMatrix4(matrix);
      let near = Infinity, far = 0, sides = 0;
      for (let k = 0; k < 3; k++) {
        const a = corners[k], b = corners[(k + 1) % 3];
        const dx = b.x - a.x, dy = b.y - a.y;
        const t = THREE.MathUtils.clamp(-(a.x * dx + a.y * dy) / (dx * dx + dy * dy || 1), 0, 1);
        near = Math.min(near, Math.hypot(a.x + dx * t, a.y + dy * t));
        far = Math.max(far, Math.hypot(a.x, a.y));
        sides += Math.sign(a.x * b.y - a.y * b.x);
      }
      // a face across the axle reaches right in to it
      if (Math.abs(sides) === 3) near = 0;
      const [a, b, c] = corners;
      out.push(near, far, Math.min(a.z, b.z, c.z), Math.max(a.z, b.z, c.z));
    }
  });
  return Float32Array.from(out);
}

function clear(spans: Float32Array, inner: number, outer: number, z0: number, z1: number): boolean {
  for (let i = 0; i < spans.length; i += 4) {
    if (spans[i] <= outer && spans[i + 1] >= inner && spans[i + 2] <= z1 && spans[i + 3] >= z0) return false;
  }
  return true;
}

const DISC_PART = /(?:^|[_ .-]|brake)(dis[ck]|rotor)s?(?![a-z])|(dis[ck]|rotor)[_ .-]?brake/i;
const CALIPER_PART = /cali(p|bre)/i;

/** Whether any mesh in the wheel, or a material on one, goes by a matching name. */
function hasPart(wheel: CarWheel, matches: (name: string) => boolean): boolean {
  let found = false;
  wheel.rotor.traverse((o) => {
    if (!(o instanceof THREE.Mesh)) return;
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) {
      if (matches(m.name) || matches(o.name)) found = true;
    }
  });
  return found;
}

/**
 * Adds whichever of a disc and caliper a wheel lacks, only where nothing in the wheel's own geometry
 * is in the way. The disc spins with the rotor; the caliper stays on the steering hub.
 */
export function fitBrakes(car: CarModel): { discs: number; calipers: number } {
  const added = { discs: 0, calipers: 0 };
  for (const wheel of car.wheels) {
    const { node, rotor, r, front } = wheel;
    // anything beside the rotor on the hub is a caliper the car came with
    if (node.children.length > 1) continue;
    const spans = sweeps(rotor);
    if (!spans.length) continue;
    let low = Infinity, high = -Infinity;
    for (let i = 0; i < spans.length; i += 4) {
      low = Math.min(low, spans[i + 2]);
      high = Math.max(high, spans[i + 3]);
    }
    const disc = hasPart(wheel, (name) => DISC_PART.test(name) && !CALIPER_PART.test(name));
    // some cars model the caliper inside the spinning wheel, where a second one would show beside it
    const caliper = hasPart(wheel, (name) => CALIPER_PART.test(name));
    if (disc && caliper) continue;
    const inward = node.position.z > 0.01 ? -1 : 1;
    // the caliper trails a front wheel's axle and leads a rear one's
    const angle = front ? Math.PI * 0.86 : Math.PI * 0.14;
    for (const depth of [0.015, 0.035, 0.06]) {
      const z = inward * depth;
      if (z - 0.033 < low || z + 0.033 > high) continue;
      if (!caliper && !clear(spans, r * 0.37, r * 0.63, z - 0.033, z + 0.033)) continue;
      if (!disc) {
        if (!clear(spans, r * 0.2, r * 0.56, z - 0.012, z + 0.012)) continue;
        const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r * 0.54, r * 0.54, 0.022, 32).rotateX(Math.PI / 2), discMaterial);
        mesh.name = "brake_disc";
        mesh.position.z = z;
        mesh.castShadow = mesh.receiveShadow = true;
        rotor.add(mesh);
        added.discs++;
      }
      if (caliper) break;
      const shape = new THREE.Shape();
      shape.absarc(0, 0, r * 0.61, angle - 0.42, angle + 0.42, false);
      shape.absarc(0, 0, r * 0.39, angle + 0.42, angle - 0.42, true);
      const geometry = new THREE.ExtrudeGeometry(shape, { depth: 0.05, bevelEnabled: false, curveSegments: 10 }).translate(0, 0, -0.025);
      geometry.clearGroups();
      const block = new THREE.Mesh(geometry, caliperMaterial);
      block.name = "brake_caliper";
      block.position.z = z;
      block.castShadow = block.receiveShadow = true;
      node.add(block);
      added.calipers++;
      break;
    }
  }
  return added;
}
