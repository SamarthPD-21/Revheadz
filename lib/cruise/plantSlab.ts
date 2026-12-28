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
  private readonly sources: (SlabCell | null)[];
  private readonly counts: Uint32Array;
  private readonly offsets: Uint32Array;
  private readonly extents: Float64Array;
  private used = 0;
  /** Bytes flagged for upload on the last write, and in total. */
  lastUploadBytes = 0;
  uploadedBytes = 0;

  constructor(geometry: THREE.BufferGeometry, material: THREE.Material, capacity: number, ranked: boolean) {
    this.sources = new Array(capacity).fill(null);
    this.counts = new Uint32Array(capacity);
    this.offsets = new Uint32Array(capacity);
    this.extents = new Float64Array(capacity * 7);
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
    const e = this.extents;
    let n = 0;
    let dirtyLo = Infinity, dirtyHi = 0;
    let lo = Infinity, hi = -Infinity, loY = Infinity, hiY = -Infinity, loZ = Infinity, hiZ = -Infinity, scale = 0;
    for (let b = 0; b < takes.length; b++) {
      const { src } = batches[b];
      const take = takes[b];
      const base = b * 7;
      if (this.sources[b] !== src || this.counts[b] !== take || this.offsets[b] !== n) {
        for (let i = 0; i < take * 16; i++) mats[n * 16 + i] = src.mats[i];
        for (let i = 0; i < take * 3; i++) cols[n * 3 + i] = src.cols[i];
        if (this.ranks) for (let i = 0; i < take; i++) this.ranks.setX(n + i, (i + src.fraction) / (src.cols.length / 3));
        e[base + 0] = e[base + 2] = e[base + 4] = Infinity; e[base + 1] = e[base + 3] = e[base + 5] = -Infinity; e[base + 6] = 0;
        for (let i = n * 16, end = (n + take) * 16; i < end; i += 16) {
          e[base + 0] = Math.min(e[base + 0], mats[i + 12]); e[base + 1] = Math.max(e[base + 1], mats[i + 12]);
          e[base + 2] = Math.min(e[base + 2], mats[i + 13]); e[base + 3] = Math.max(e[base + 3], mats[i + 13]);
          e[base + 4] = Math.min(e[base + 4], mats[i + 14]); e[base + 5] = Math.max(e[base + 5], mats[i + 14]);
          // a leaning crown's shear stretches past its columns, so it is added on top
          const column = Math.max(mats[i] ** 2 + mats[i + 1] ** 2 + mats[i + 2] ** 2, mats[i + 5] ** 2, mats[i + 8] ** 2 + mats[i + 9] ** 2 + mats[i + 10] ** 2);
          e[base + 6] = Math.max(e[base + 6], Math.sqrt(column) + Math.sqrt(mats[i + 4] ** 2 + mats[i + 6] ** 2));
        }
        this.sources[b] = src; this.counts[b] = take; this.offsets[b] = n;
        dirtyLo = Math.min(dirtyLo, n); dirtyHi = Math.max(dirtyHi, n + take);
      }
      lo = Math.min(lo, e[base + 0]); hi = Math.max(hi, e[base + 1]);
      loY = Math.min(loY, e[base + 2]); hiY = Math.max(hiY, e[base + 3]);
      loZ = Math.min(loZ, e[base + 4]); hiZ = Math.max(hiZ, e[base + 5]);
      scale = Math.max(scale, e[base + 6]);
      n += take;
    }
    for (let b = takes.length; b < this.used; b++) this.sources[b] = null;
    this.used = takes.length;
    this.mesh.count = n;
    this.fitBounds(n, lo, hi, loY, hiY, loZ, hiZ, scale);
    uploadSpan(this.mesh.instanceMatrix, dirtyLo, dirtyHi);
    if (this.ranks) uploadSpan(this.ranks, dirtyLo, dirtyHi);
    uploadSpan(this.mesh.instanceColor!, dirtyLo, dirtyHi);
    const changed = dirtyHi > dirtyLo ? dirtyHi - dirtyLo : 0;
    this.lastUploadBytes = changed * (16 + 3 + (this.ranks ? 1 : 0)) * 4;
    this.uploadedBytes += this.lastUploadBytes;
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

/** Compass wedges the far trees are split into, round a core that surrounds the camera. */
const SECTORS = 6;
/** Room in the core and in each wedge, as a share of the whole; what does not fit goes to the overflow. */
const CORE_SHARE = 1 / 3;
const SECTOR_SHARE = 1 / 6;

/**
 * One kind of distant plant as several slabs that are each culled on their own: the core, the wedges, and
 * last an overflow as large as the whole capacity, so a crowded wedge never drops a plant.
 */
export class PlantSectors {
  readonly slabs: PlantSlab[];
  private readonly batches: PlantBatch<SlabCell>[][];
  private readonly takes: number[][];
  private readonly filled = new Int32Array(SECTORS + 2);
  private readonly lengths = new Int32Array(SECTORS + 2);

  constructor(geometry: THREE.BufferGeometry, material: THREE.Material, capacity: number) {
    this.slabs = Array.from({ length: SECTORS + 2 }, (_, i) => {
      const share = i === 0 ? CORE_SHARE : i <= SECTORS ? SECTOR_SHARE : 1;
      // each slab hangs its own rank attribute on its geometry, so none can be shared
      return new PlantSlab(i ? geometry.clone() : geometry, material, Math.ceil(capacity * share), true);
    });
    for (const { mesh } of this.slabs) mesh.visible = false;
    this.batches = this.slabs.map(() => []);
    this.takes = this.slabs.map(() => []);
  }

  /**
   * Shares out batches already packed to the global capacity (`takes` in step with `batches`), by where each
   * cell stands from (x, z): within `core` metres, else by compass wedge.
   */
  write(batches: PlantBatch<SlabCell>[], takes: number[], x: number, z: number, core: number): number {
    const { filled, lengths } = this;
    const overflow = SECTORS + 1;
    filled.fill(0);
    lengths.fill(0);
    for (let i = 0; i < takes.length; i++) {
      const batch = batches[i];
      const dx = batch.src.x - x, dz = batch.src.z - z;
      let at = 0;
      if (dx * dx + dz * dz >= core * core) {
        // the "diamond angle", 0..4 round the compass: near enough equal wedges without atan2 for every cell
        const along = dx / (Math.abs(dx) + Math.abs(dz));
        at = 1 + Math.min(SECTORS - 1, Math.floor((dz < 0 ? 3 + along : 1 - along) * (SECTORS / 4)));
      }
      if (filled[at] + takes[i] > this.slabs[at].capacity) at = overflow;
      filled[at] += takes[i];
      this.batches[at][lengths[at]] = batch;
      this.takes[at][lengths[at]++] = takes[i];
    }
    let n = 0;
    for (let at = 0; at < this.slabs.length; at++) {
      this.takes[at].length = lengths[at];
      const slab = this.slabs[at];
      n += slab.write(this.batches[at], this.takes[at]);
      slab.mesh.visible = slab.mesh.count > 0;
    }
    return n;
  }
}
