import * as THREE from "three";
import { uploadSpan } from "./uploadRange";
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
  private readonly slots: { src: SlabCell | null; take: number; offset: number; ext: Float64Array }[] = [];
  private used = 0;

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

  /**
   * Copies the first `takes[i]` instances of each batch, back to back. A slot holding the same cell, take and
   * offset as the last write keeps its data, its cached extent and its GPU copy; only changed slots are rewritten
   * and uploaded.
   */
  write(batches: PlantBatch<SlabCell>[], takes: number[]): number {
    const mats = this.mesh.instanceMatrix.array as Float32Array;
    const cols = this.mesh.instanceColor!.array as Float32Array;
    const prev = this.slots;
    let n = 0;
    let dirtyLo = Infinity, dirtyHi = 0;
    let lo = Infinity, hi = -Infinity, loY = Infinity, hiY = -Infinity, loZ = Infinity, hiZ = -Infinity, scale2 = 0;
    for (let b = 0; b < takes.length; b++) {
      const { src } = batches[b];
      const take = takes[b];
      const slot = (prev[b] ??= { src: null, take: 0, offset: 0, ext: new Float64Array(7) });
      const e = slot.ext;
      if (slot.src !== src || slot.take !== take || slot.offset !== n) {
        mats.set(src.mats.subarray(0, take * 16), n * 16);
        cols.set(src.cols.subarray(0, take * 3), n * 3);
        if (this.ranks) for (let i = 0; i < take; i++) this.ranks.setX(n + i, (i + src.fraction) / (src.cols.length / 3));
        e[0] = e[2] = e[4] = Infinity; e[1] = e[3] = e[5] = -Infinity; e[6] = 0;
        for (let i = n * 16, end = (n + take) * 16; i < end; i += 16) {
          e[0] = Math.min(e[0], mats[i + 12]); e[1] = Math.max(e[1], mats[i + 12]);
          e[2] = Math.min(e[2], mats[i + 13]); e[3] = Math.max(e[3], mats[i + 13]);
          e[4] = Math.min(e[4], mats[i + 14]); e[5] = Math.max(e[5], mats[i + 14]);
          e[6] = Math.max(e[6], mats[i] ** 2 + mats[i + 1] ** 2 + mats[i + 2] ** 2, mats[i + 4] ** 2 + mats[i + 5] ** 2 + mats[i + 6] ** 2, mats[i + 8] ** 2 + mats[i + 9] ** 2 + mats[i + 10] ** 2);
        }
        slot.src = src; slot.take = take; slot.offset = n;
        dirtyLo = Math.min(dirtyLo, n); dirtyHi = Math.max(dirtyHi, n + take);
      }
      lo = Math.min(lo, e[0]); hi = Math.max(hi, e[1]);
      loY = Math.min(loY, e[2]); hiY = Math.max(hiY, e[3]);
      loZ = Math.min(loZ, e[4]); hiZ = Math.max(hiZ, e[5]);
      scale2 = Math.max(scale2, e[6]);
      n += take;
    }
    for (let b = takes.length; b < this.used && prev[b]; b++) prev[b].src = null;
    this.used = takes.length;
    this.mesh.count = n;
    this.fitBounds(n, lo, hi, loY, hiY, loZ, hiZ, Math.sqrt(scale2));
    uploadSpan(this.mesh.instanceMatrix, dirtyLo, dirtyHi);
    if (this.ranks) uploadSpan(this.ranks, dirtyLo, dirtyHi);
    uploadSpan(this.mesh.instanceColor!, dirtyLo, dirtyHi);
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
