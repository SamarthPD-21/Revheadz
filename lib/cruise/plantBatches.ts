import { sceneryDensity } from "./scenery";
import { sceneryBand, SCENERY_CELL, SCENERY_LOOKAHEAD } from "./streaming";

/** One 20 m cell of one plant kind: where it is, its instances' colours (3 floats each) and its rounding fraction. */
export interface PlantCell {
  x: number;
  z: number;
  cols: { length: number };
  fraction: number;
}

/** A chosen cell: how many of its instances to draw and how far it is from the plant centre. */
export interface PlantBatch<C extends PlantCell = PlantCell> {
  src: C;
  distance: number;
  count: number;
}

export interface PlantSelection {
  camTile: { x: number; z: number };
  centre: { x: number; y: number };
  tileSize: number;
  /** Farthest tile ring (from the camera tile) that is looked at. */
  ringLimit: number;
  meadow: boolean;
  distant: boolean;
  start: number;
  end: number;
  density: number;
  reach: number;
  grassReach: number;
}

/** Optional counters filled in place while selecting and packing batches. */
export interface BatchStats {
  poolMisses: number;
  rejectedBatches: number;
}

/** How many of a cell's `total` plants are drawn solid: always the first ones. */
export const drawnCount = (total: number, density: number, fraction: number) => Math.floor(total * density + fraction);

/** Chooses the cells (and how many instances of each) that fill one instanced mesh, in tile order. */
export function selectPlantBatches<T extends PlantCell>(
  s: PlantSelection & { tiles: Iterable<{ ix: number; iz: number; ready: T[] }> },
  out: PlantBatch<T>[] = [],
  pool: PlantBatch<T>[] = [],
  stats?: BatchStats,
): PlantBatch<T>[] {
  out.length = 0;
  const { camTile, centre, tileSize, meadow, distant } = s;
  // At a tile corner even the diagonal meadow can be right beside the camera.
  const ringLimit = meadow ? Math.max(Math.SQRT2, s.ringLimit) : s.ringLimit;
  for (const tile of s.tiles) {
    if (Math.hypot(tile.ix - camTile.x, tile.iz - camTile.z) > ringLimit) continue;
    for (const src of tile.ready) {
      const distance = Math.hypot(src.x - centre.x, src.z - centre.y);
      if (meadow && distance > s.grassReach + SCENERY_LOOKAHEAD + SCENERY_CELL / Math.SQRT2) continue;
      if (!meadow && !distant && !sceneryBand(distance, s.start, s.end).near) continue;
      const fromTileCentre = Math.hypot(src.x - (camTile.x + 0.5) * tileSize, src.z - (camTile.z + 0.5) * tileSize);
      const density = distant ? Math.min(1, s.density * sceneryDensity(Math.max(0, fromTileCentre - tileSize / Math.SQRT2 - SCENERY_CELL / Math.SQRT2), s.reach) + 0.04) : s.density;
      const total = src.cols.length / 3;
      const count = distant ? Math.ceil(total * density) : drawnCount(total, density, src.fraction);
      if (count) {
        // pool[i] is only ever the i-th pushed batch of a pass, so sorting `out` cannot alias two slots
        const slot = out.length;
        if (stats && slot >= pool.length) stats.poolMisses++;
        const batch = (pool[slot] ??= { src, distance, count });
        batch.src = src;
        batch.distance = distance;
        batch.count = count;
        out.push(batch);
      }
    }
  }
  return out;
}

const byDistance = (a: PlantBatch, b: PlantBatch) => a.distance - b.distance;

/** Sorts nearest first when asked (shadow casters), then fits the cells into `capacity` instances. `takes` is cleared and refilled. */
export function packPlantBatches<T extends PlantCell>(batches: PlantBatch<T>[], capacity: number, nearestFirst: boolean, takes: number[] = [], out = { takes, used: 0, shadowCount: 0 }, stats?: BatchStats, casterDistance = 40): { takes: number[]; used: number; shadowCount: number } {
  if (nearestFirst) batches.sort(byDistance);
  takes.length = 0;
  let n = 0;
  let shadowCount = 0;
  const casterLimit = casterDistance + SCENERY_CELL / Math.SQRT2 + SCENERY_LOOKAHEAD;
  let i = 0;
  for (; i < batches.length; i++) {
    const { distance, count } = batches[i];
    const take = Math.min(capacity - n, count);
    if (take <= 0) {
      if (stats) for (let j = i; j < batches.length; j++) stats.rejectedBatches++;
      break;
    }
    takes.push(take);
    n += take;
    if (stats && take < count) stats.rejectedBatches++;
    if (distance <= casterLimit) shadowCount = n;
  }
  out.takes = takes;
  out.used = n;
  out.shadowCount = shadowCount;
  return out;
}
