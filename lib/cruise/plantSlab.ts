import * as THREE from "three";
import { uploadUsed } from "./uploadRange";
import type { PlantBatch, PlantCell } from "./plantBatches";

/** A cell whose instances can be copied into a slab: 16 floats of matrix and 3 of colour per instance. */
export interface SlabCell extends PlantCell {
  mats: Float32Array;
  cols: Float32Array;
  fraction: number;
}

/**
 * Owns the fixed-capacity matrix, colour and (for impostor cards) rank buffers of one instanced mesh,
 * so a refill only ever rewrites ranges of storage that is allocated once and freed once.
 */
export class PlantSlab {
  readonly mesh: THREE.InstancedMesh;
  private readonly ranks: THREE.InstancedBufferAttribute | null;

  constructor(geometry: THREE.BufferGeometry, material: THREE.Material, capacity: number, ranked: boolean) {
    this.mesh = new THREE.InstancedMesh(geometry, material, capacity);
    this.mesh.count = 0;
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    this.ranks = ranked ? new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1) : null;
    if (this.ranks) geometry.setAttribute("sceneryRank", this.ranks);
  }

  get capacity(): number {
    return this.mesh.instanceMatrix.count;
  }

  /** Copies the first `takes[i]` instances of each batch, back to back, and uploads only the used prefix. */
  write(batches: PlantBatch<SlabCell>[], takes: number[]): number {
    const mats = this.mesh.instanceMatrix.array as Float32Array;
    const cols = this.mesh.instanceColor!.array as Float32Array;
    let n = 0;
    for (let b = 0; b < takes.length; b++) {
      const { src } = batches[b];
      const take = takes[b];
      mats.set(src.mats.subarray(0, take * 16), n * 16);
      cols.set(src.cols.subarray(0, take * 3), n * 3);
      if (this.ranks) for (let i = 0; i < take; i++) this.ranks.setX(n + i, (i + src.fraction) / (src.cols.length / 3));
      n += take;
    }
    this.mesh.count = n;
    uploadUsed(this.mesh.instanceMatrix, n);
    if (this.ranks) uploadUsed(this.ranks, n);
    uploadUsed(this.mesh.instanceColor!, n);
    return n;
  }

  dispose(): void {
    this.mesh.dispose();
    this.mesh.geometry.dispose();
  }
}
