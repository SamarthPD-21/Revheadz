import * as THREE from "three";
import { uploadSpan } from "./uploadRange";
import { classifyAABB, classifySphere, type CullResult, type Plane } from "./visibility";
import type { PlantBatch, PlantCell } from "./plantBatches";
import { FOLIAGE_BOUNDS_MARGIN, MAX_FOLIAGE_DISPLACEMENT } from "./foliage";

/** Metres added to every instance's reach for wind sway and billboard turning. */
const BOUNDS_MARGIN = Math.max(FOLIAGE_BOUNDS_MARGIN, MAX_FOLIAGE_DISPLACEMENT + 2.5);

const OUTSIDE = 0;
const INSIDE = 1;
const PARTIAL = 2;
const HIT: Record<CullResult, number> = { outside: OUTSIDE, inside: INSIDE, intersect: PARTIAL };

/** How far a matrix can stretch the model; a leaning crown's shear reaches past its columns, so it is added on top. */
function stretch(m: Float32Array, i: number): number {
  const column = Math.max(m[i] ** 2 + m[i + 1] ** 2 + m[i + 2] ** 2, m[i + 5] ** 2, m[i + 8] ** 2 + m[i + 9] ** 2 + m[i + 10] ** 2);
  return Math.sqrt(column) + Math.sqrt(m[i + 4] ** 2 + m[i + 6] ** 2);
}

/** A cell whose instances can be copied into a slab: 16 floats of matrix and 3 of colour per instance. */
export interface SlabCell extends PlantCell {
  mats: Float32Array;
  cols: Float32Array;
  fraction: number;
}

export interface PlantCull {
  main?: readonly Plane[];
  shadow?: readonly Plane[];
  reflection?: readonly Plane[];
  perInstance?: boolean;
  shadowPrefix?: number;
  occluded?: (minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number) => boolean;
}

/**
 * Owns the fixed-capacity matrix, colour and (for impostor cards) rank buffers of one instanced mesh,
 * so a refill only ever rewrites ranges of storage that is allocated once and freed once.
 */
export class PlantSlab {
  readonly mesh: THREE.InstancedMesh;
  private readonly ranks: THREE.InstancedBufferAttribute | null;
  // what the buffers hold: runs of neighbouring instances of one cell, laid back to back
  private readonly runSrc: (SlabCell | null)[];
  private readonly runStart: Uint32Array;
  private readonly runLength: Uint32Array;
  private readonly runOffset: Uint32Array;
  private readonly runExtent: Float64Array;
  private runs = 0;
  // one box and view result per batch slot; a box is only worked out again when its slot changes
  private readonly boxSrc: (SlabCell | null)[];
  private readonly boxTake: Uint32Array;
  private readonly box: Float64Array;
  private readonly hits: Uint8Array;
  private boxReach = 0;
  private main: readonly Plane[] | undefined;
  private shadow: readonly Plane[] | undefined;
  private reflection: readonly Plane[] | undefined;
  private written = 0;
  private nextRun = 0;
  private dirtyLo = Infinity;
  private dirtyHi = 0;
  /** Bytes flagged for upload on the last write, and in total. */
  lastUploadBytes = 0;
  uploadedBytes = 0;
  /** Cell boxes worked out since the slab was made. */
  boundsBuilt = 0;
  shadowCount = 0;

  constructor(geometry: THREE.BufferGeometry, material: THREE.Material, capacity: number, ranked: boolean) {
    this.runSrc = new Array(capacity).fill(null);
    this.runStart = new Uint32Array(capacity);
    this.runLength = new Uint32Array(capacity);
    this.runOffset = new Uint32Array(capacity);
    this.runExtent = new Float64Array(capacity * 7);
    this.boxSrc = new Array(capacity).fill(null);
    this.boxTake = new Uint32Array(capacity);
    this.box = new Float64Array(capacity * 6);
    this.hits = new Uint8Array(capacity * 3);
    this.mesh = new THREE.InstancedMesh(geometry, material, capacity);
    this.mesh.count = 0;
    this.mesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
    this.ranks = ranked ? new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1) : null;
    if (this.ranks) geometry.setAttribute("sceneryRank", this.ranks);
  }

  get capacity(): number {
    return this.mesh.instanceMatrix.count;
  }

  /** How far the model reaches from its instance origin at unit scale. */
  private modelReach(): number {
    const geo = this.mesh.geometry;
    if (!geo.boundingSphere) geo.computeBoundingSphere();
    return geo.boundingSphere!.center.length() + geo.boundingSphere!.radius;
  }

  private fillBox(slot: number, src: SlabCell, take: number): void {
    if (this.boxSrc[slot] === src && this.boxTake[slot] === take) return;
    let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity, scale = 0;
    const m = src.mats;
    for (let i = 0, end = take * 16; i < end; i += 16) {
      const x = m[i + 12], y = m[i + 13], z = m[i + 14];
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
      scale = Math.max(scale, stretch(m, i));
    }
    const reach = this.boxReach * scale + BOUNDS_MARGIN;
    const b = this.box, at = slot * 6;
    b[at] = minX - reach; b[at + 1] = minY - reach; b[at + 2] = minZ - reach;
    b[at + 3] = maxX + reach; b[at + 4] = maxY + reach; b[at + 5] = maxZ + reach;
    this.boxSrc[slot] = src;
    this.boxTake[slot] = take;
    this.boundsBuilt++;
  }

  private classifySlot(planes: readonly Plane[], slot: number): number {
    const b = this.box, at = slot * 6;
    return HIT[classifyAABB(planes, b[at], b[at + 1], b[at + 2], b[at + 3], b[at + 4], b[at + 5])];
  }

  private instanceSeen(planes: readonly Plane[], src: SlabCell, i: number): boolean {
    const m = src.mats, at = i * 16;
    return classifySphere(planes, m[at + 12], m[at + 13], m[at + 14], this.boxReach * stretch(m, at) + BOUNDS_MARGIN) !== "outside";
  }

  /** Whether instance `i` of the cell in `slot` is in the shadow frustum, testing it alone if the cell is only partly in. */
  private casts(slot: number, src: SlabCell, i: number): boolean {
    return this.hits[slot * 3 + 1] !== PARTIAL || this.instanceSeen(this.shadow!, src, i);
  }

  /** Whether instance `i` shows to the camera or the mirror. */
  private seen(slot: number, src: SlabCell, i: number): boolean {
    const main = this.hits[slot * 3], mirrored = this.hits[slot * 3 + 2];
    if (main === INSIDE || mirrored === INSIDE) return true;
    return (main === PARTIAL && this.instanceSeen(this.main!, src, i)) || (mirrored === PARTIAL && this.instanceSeen(this.reflection!, src, i));
  }

  /** Appends instances [start, start+length) of a cell, rewriting them only if something else is there now. */
  private put(src: SlabCell, start: number, length: number): void {
    if (length <= 0) return;
    const r = this.nextRun++;
    const n = this.written;
    this.written = n + length;
    if (this.runSrc[r] === src && this.runStart[r] === start && this.runLength[r] === length && this.runOffset[r] === n) return;
    const mats = this.mesh.instanceMatrix.array as Float32Array;
    const cols = this.mesh.instanceColor!.array as Float32Array;
    for (let i = 0; i < length * 16; i++) mats[n * 16 + i] = src.mats[start * 16 + i];
    for (let i = 0; i < length * 3; i++) cols[n * 3 + i] = src.cols[start * 3 + i];
    if (this.ranks) for (let i = 0; i < length; i++) this.ranks.setX(n + i, (start + i + src.fraction) / (src.cols.length / 3));
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, z0 = Infinity, z1 = -Infinity, scale = 0;
    for (let i = n * 16, end = (n + length) * 16; i < end; i += 16) {
      x0 = Math.min(x0, mats[i + 12]); x1 = Math.max(x1, mats[i + 12]);
      y0 = Math.min(y0, mats[i + 13]); y1 = Math.max(y1, mats[i + 13]);
      z0 = Math.min(z0, mats[i + 14]); z1 = Math.max(z1, mats[i + 14]);
      scale = Math.max(scale, stretch(mats, i));
    }
    const e = this.runExtent, at = r * 7;
    e[at] = x0; e[at + 1] = x1; e[at + 2] = y0; e[at + 3] = y1; e[at + 4] = z0; e[at + 5] = z1; e[at + 6] = scale;
    this.runSrc[r] = src; this.runStart[r] = start; this.runLength[r] = length; this.runOffset[r] = n;
    this.dirtyLo = Math.min(this.dirtyLo, n);
    this.dirtyHi = Math.max(this.dirtyHi, n + length);
  }

  /** Casters of a partly shadowed cell (`casting`), or those left over that still show. */
  private putEach(slot: number, src: SlabCell, to: number, casting: boolean): void {
    let start = 0;
    for (let i = 0; i < to; i++) {
      const keep = casting ? this.casts(slot, src, i) : !this.casts(slot, src, i) && this.seen(slot, src, i);
      if (keep) continue;
      this.put(src, start, i - start);
      start = i + 1;
    }
    this.put(src, start, to - start);
  }

  /** The instances of [from, to) that show to the camera or the mirror. */
  private putSeen(slot: number, src: SlabCell, from: number, to: number, perInstance: boolean): void {
    const main = this.hits[slot * 3], mirrored = this.hits[slot * 3 + 2];
    if (main === OUTSIDE && mirrored === OUTSIDE) return;
    if (!perInstance || main === INSIDE || mirrored === INSIDE) return this.put(src, from, to - from);
    let start = from;
    for (let i = from; i < to; i++) {
      if (this.seen(slot, src, i)) continue;
      this.put(src, start, i - start);
      start = i + 1;
    }
    this.put(src, start, to - start);
  }

  /** Lays out the cells in view: everything that casts a shadow first, then what only shows. */
  private putCulled(batches: PlantBatch<SlabCell>[], takes: number[], cull: PlantCull): void {
    const main = (this.main = cull.main);
    const shadow = (this.shadow = cull.shadow);
    const reflection = (this.reflection = cull.reflection);
    const perInstance = cull.perInstance ?? false;
    const prefix = cull.shadowPrefix ?? Infinity;
    const reach = this.modelReach();
    if (reach !== this.boxReach) {
      this.boxReach = reach;
      this.boxSrc.fill(null);
    }
    const hits = this.hits;
    for (let b = 0, before = 0; b < takes.length; before += takes[b], b++) {
      const { src } = batches[b];
      const take = takes[b];
      this.fillBox(b, src, take);
      hits[b * 3] = main ? this.classifySlot(main, b) : INSIDE;
      if (hits[b * 3] !== OUTSIDE && cull.occluded) {
        const at = b * 6;
        if (cull.occluded(this.box[at], this.box[at + 1], this.box[at + 2], this.box[at + 3], this.box[at + 4], this.box[at + 5])) hits[b * 3] = OUTSIDE;
      }
      hits[b * 3 + 1] = shadow ? this.classifySlot(shadow, b) : INSIDE;
      hits[b * 3 + 2] = reflection ? this.classifySlot(reflection, b) : OUTSIDE;
      const casters = Math.max(0, Math.min(take, prefix - before));
      if (hits[b * 3 + 1] === OUTSIDE || !casters) continue;
      if (perInstance && hits[b * 3 + 1] === PARTIAL) this.putEach(b, src, casters, true);
      else this.put(src, 0, casters);
    }
    this.shadowCount = this.written;
    for (let b = 0, before = 0; b < takes.length; before += takes[b], b++) {
      const { src } = batches[b];
      const take = takes[b];
      const shadowed = hits[b * 3 + 1];
      const casters = shadowed === OUTSIDE ? 0 : Math.max(0, Math.min(take, prefix - before));
      if (casters && perInstance && shadowed === PARTIAL) this.putEach(b, src, casters, false);
      this.putSeen(b, src, casters, take, perInstance);
    }
  }

  /**
   * Copies the first `takes[i]` instances of each batch, back to back, leaving out what `cull` puts out of view.
   * A run holding the same instances at the same offset as the last write keeps its data, its cached extent and
   * its GPU copy; only changed runs are rewritten and uploaded.
   */
  write(batches: PlantBatch<SlabCell>[], takes: number[], cull?: PlantCull): number {
    this.written = 0;
    this.nextRun = 0;
    this.dirtyLo = Infinity;
    this.dirtyHi = 0;
    if (cull) this.putCulled(batches, takes, cull);
    else {
      for (let b = 0; b < takes.length; b++) this.put(batches[b].src, 0, takes[b]);
      this.shadowCount = this.written;
    }
    const n = this.written;
    for (let r = this.nextRun; r < this.runs; r++) this.runSrc[r] = null;
    this.runs = this.nextRun;
    this.mesh.count = n;
    let lo = Infinity, hi = -Infinity, loY = Infinity, hiY = -Infinity, loZ = Infinity, hiZ = -Infinity, scale = 0;
    const e = this.runExtent;
    for (let at = 0, end = this.runs * 7; at < end; at += 7) {
      lo = Math.min(lo, e[at]); hi = Math.max(hi, e[at + 1]);
      loY = Math.min(loY, e[at + 2]); hiY = Math.max(hiY, e[at + 3]);
      loZ = Math.min(loZ, e[at + 4]); hiZ = Math.max(hiZ, e[at + 5]);
      scale = Math.max(scale, e[at + 6]);
    }
    this.fitBounds(n, lo, hi, loY, hiY, loZ, hiZ, scale);
    const { dirtyLo, dirtyHi } = this;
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
    const modelReach = this.modelReach();
    const sphere = (this.mesh.boundingSphere ??= new THREE.Sphere());
    if (!n) return void sphere.set(sphere.center.set(0, -1e5, 0), 0);
    sphere.center.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    sphere.radius = Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2 + modelReach * scale + BOUNDS_MARGIN;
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
  write(batches: PlantBatch<SlabCell>[], takes: number[], x: number, z: number, core: number, cull?: PlantCull): number {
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
      n += slab.write(this.batches[at], this.takes[at], cull);
      slab.mesh.visible = slab.mesh.count > 0;
    }
    return n;
  }
}
