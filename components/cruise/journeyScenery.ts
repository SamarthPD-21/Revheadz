import * as THREE from "three";
import { landmarkFor, villageLots, LANDMARK_SPACING, type Landmark } from "../../lib/cruise/landmarks";
import type { Landscape } from "../../lib/cruise/terrain";

export class JourneyScenery {
  readonly group = new THREE.Group();
  private readonly walls = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xb9ad92, roughness: 0.95 }), 12);
  private readonly roofs = new THREE.InstancedMesh(new THREE.ConeGeometry(1, 1, 4), new THREE.MeshStandardMaterial({ color: 0x675c55, roughness: 1 }), 12);
  private readonly matrix = new THREE.Object3D();
  private block = -1;
  private readonly cache = new Map<number, Landmark>();
  private village = -1;
  landmarks: Landmark[] = [];
  constructor(private readonly land: Landscape) {
    this.group.add(this.walls, this.roofs);
    this.walls.count = this.roofs.count = 0;
  }
  update(s: number): void {
    const block = Math.floor(s / LANDMARK_SPACING);
    if (block === this.block) return;
    this.block = block;
    this.landmarks = [];
    for (let index = Math.max(0, block - 1); index <= block + 1; index++) {
      let place = this.cache.get(index);
      if (!place) { place = landmarkFor(this.land, index); this.cache.set(index, place); }
      this.landmarks.push(place);
    }
    for (const index of this.cache.keys()) if (index < block - 1 || index > block + 1) this.cache.delete(index);
    const village = this.landmarks.find((p) => p.kind === "Village");
    const id = village ? Math.floor(village.s / LANDMARK_SPACING) : -1;
    if (id === this.village) return;
    this.village = id;
    this.walls.count = this.roofs.count = 0;
    if (village) {
      for (const lot of villageLots(this.land, village.s)) {
        const { x, y, z, heading } = lot;
        const n = this.walls.count++;
        this.roofs.count++;
        this.matrix.position.set(x, y + 2.6, z);
        this.matrix.rotation.set(0, -heading, 0);
        this.matrix.scale.set(8, 6, 7);
        this.matrix.updateMatrix(); this.walls.setMatrixAt(n, this.matrix.matrix);
        this.matrix.position.y = y + 6.8;
        this.matrix.rotation.y += Math.PI / 4;
        this.matrix.scale.set(6.6, 3, 6.6);
        this.matrix.updateMatrix(); this.roofs.setMatrixAt(n, this.matrix.matrix);
      }
    }
    this.walls.instanceMatrix.needsUpdate = this.roofs.instanceMatrix.needsUpdate = true;
    this.walls.computeBoundingSphere(); this.roofs.computeBoundingSphere();
  }
  dispose(): void {
    this.walls.geometry.dispose(); this.walls.material.dispose();
    this.roofs.geometry.dispose(); this.roofs.material.dispose();
  }
}
