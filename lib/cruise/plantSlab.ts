import * as THREE from "three";
import { uploadUsed } from "./uploadRange";
import type { PlantBatch, PlantCell } from "./plantBatches";

/** Metres added to every instance's reach for wind sway and billboard turning. */
const BOUNDS_MARGIN = 4;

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
    let lo = Infinity, hi = -Infinity, loY = Infinity, hiY = -Infinity, loZ = Infinity, hiZ = -Infinity, scale2 = 0;
    for (let b = 0; b < takes.length; b++) {
      const { src } = batches[b];
      const take = takes[b];
      mats.set(src.mats.subarray(0, take * 16), n * 16);
      for (let i = n * 16, end = (n + take) * 16; i < end; i += 16) {
        lo = Math.min(lo, mats[i + 12]); hi = Math.max(hi, mats[i + 12]);
        loY = Math.min(loY, mats[i + 13]); hiY = Math.max(hiY, mats[i + 13]);
        loZ = Math.min(loZ, mats[i + 14]); hiZ = Math.max(hiZ, mats[i + 14]);
        scale2 = Math.max(scale2, mats[i] ** 2 + mats[i + 1] ** 2 + mats[i + 2] ** 2, mats[i + 4] ** 2 + mats[i + 5] ** 2 + mats[i + 6] ** 2, mats[i + 8] ** 2 + mats[i + 9] ** 2 + mats[i + 10] ** 2);
      }
      cols.set(src.cols.subarray(0, take * 3), n * 3);
      if (this.ranks) for (let i = 0; i < take; i++) this.ranks.setX(n + i, (i + src.fraction) / (src.cols.length / 3));
      n += take;
    }
    this.mesh.count = n;
    this.fitBounds(n, lo, hi, loY, hiY, loZ, hiZ, Math.sqrt(scale2));
    uploadUsed(this.mesh.instanceMatrix, n);
    if (this.ranks) uploadUsed(this.ranks, n);
    uploadUsed(this.mesh.instanceColor!, n);
    return n;
  }

  /** Sphere around the written instance origins, grown by the model's reach and `BOUNDS_MARGIN` for sway. */
  private fitBounds(n: number, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, scale: number): void {
    const geo = this.mesh.geometry;
    if (!geo.boundingSphere) geo.computeBoundingSphere();
    const sphere = (this.mesh.boundingSphere ??= new THREE.Sphere());
    if (!n) return void sphere.set(sphere.center.set(0, -1e5, 0), 0);
    sphere.center.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    const reach = (geo.boundingSphere!.center.length() + geo.boundingSphere!.radius) * scale + BOUNDS_MARGIN;
    sphere.radius = Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2 + reach;
  }

  dispose(): void {
    this.mesh.dispose();
    this.mesh.geometry.dispose();
  }
}
