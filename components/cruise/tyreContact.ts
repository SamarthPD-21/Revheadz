import * as THREE from "three";
import { TYRE_PATCH_LENGTH, TYRE_PATCH_MARGIN, TYRE_PATCH_OPACITY, contactGrounding, tyrePatchAlpha } from "../../lib/cruise/shadows";
import type { CarModel } from "./carModel";

const SIZE = 64;
/** Height above the road, clear of the body's own patch (m). */
const LIFT = 0.014;

let shared: { geometry: THREE.PlaneGeometry; map: THREE.DataTexture } | null = null;
function assets() {
  if (shared) return shared;
  const data = new Uint8Array(SIZE * SIZE * 4);
  for (let j = 0; j < SIZE; j++) for (let i = 0; i < SIZE; i++) {
    const alpha = tyrePatchAlpha(((i + 0.5) / SIZE) * 2 - 1, ((j + 0.5) / SIZE) * 2 - 1);
    data[(j * SIZE + i) * 4 + 3] = Math.round(alpha * 255);
  }
  const map = new THREE.DataTexture(data, SIZE, SIZE);
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  // lying flat: u runs along the car, v across it
  return (shared = { geometry: new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), map });
}

/**
 * The soft darkening where each tyre meets the road, finer than the sun's shadow map can draw it.
 * Make it while the car still stands at the origin, before it is placed in the world.
 */
export class TyreContacts {
  private readonly patches: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>[];

  constructor(private readonly car: CarModel) {
    const { geometry, map } = assets();
    car.root.updateMatrixWorld(true);
    const box = new THREE.Box3();
    this.patches = car.wheels.map((wheel) => {
      box.setFromObject(wheel.rotor);
      const found = box.max.z - box.min.z;
      const known = Number.isFinite(found);
      const width = known ? Math.max(0.12, Math.min(0.32, found)) : 0.22;
      const material = new THREE.MeshBasicMaterial({ color: 0x000000, map, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
      const patch = new THREE.Mesh(geometry, material);
      patch.name = "tyre-contact";
      patch.position.set(wheel.node.position.x, LIFT, known ? (box.min.z + box.max.z) / 2 : wheel.node.position.z);
      patch.scale.set(TYRE_PATCH_LENGTH, 1, width + TYRE_PATCH_MARGIN);
      patch.renderOrder = -0.5;
      car.root.add(patch);
      return patch;
    });
  }

  /** Follows the steering and the road under each wheel, and fades each patch as its wheel unloads. */
  update(shares: ArrayLike<number> | undefined, drops: readonly { drop: number }[], airborne: boolean): void {
    for (let i = 0; i < this.patches.length; i++) {
      const patch = this.patches[i];
      // a wheel carrying a fair part of its even share is fully down
      const load = shares && i < shares.length ? Math.min(1, shares[i] * this.patches.length * 1.5) : 1;
      // a loaded wheel's drop is the road's height under it: the patch rides it, or a rise would bury it
      const grounded = contactGrounding(load, 0, airborne);
      patch.position.y = LIFT + (drops[i]?.drop ?? 0);
      patch.visible = grounded > 0.01;
      patch.material.opacity = TYRE_PATCH_OPACITY * grounded;
      patch.rotation.y = this.car.wheels[i].node.rotation.y;
    }
  }

  dispose(): void {
    for (const patch of this.patches) {
      patch.removeFromParent();
      patch.material.dispose();
    }
  }
}
