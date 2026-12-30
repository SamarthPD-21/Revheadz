/** Conservative camera-relative angular horizon for terrain occlusion. */

export interface HorizonBin {
  /** Highest occluded elevation angle (radians-like tan proxy: (y-camY)/dist) proven by opaque terrain. */
  angle: number;
  /** Nearest occluder distance that established this bin, or Infinity when empty. */
  distance: number;
}

export interface Horizon {
  bins: Float32Array; // elevation angle per bin
  dist: Float32Array; // nearest occluder distance per bin
  binCount: number;
  /** Camera yaw at build time (radians), for invalidation. */
  yaw: number;
  camX: number;
  camY: number;
  camZ: number;
  valid: boolean;
}

export interface OccluderBlock {
  minX: number; minY: number; minZ: number;
  maxX: number; maxY: number; maxZ: number;
  /** Minimum horizontal distance from camera to this block (conservative, >=0). */
  nearDist: number;
  /** Maximum horizontal distance from camera to this block. */
  farDist: number;
}

export const HORIZON_BINS_LOW = 64;
export const HORIZON_BINS_MEDIUM = 128;
export const HORIZON_BINS_HIGH = 192;
export const HORIZON_BINS_ULTRA = 256;

export function horizonBinsForTier(tier: number): number {
  if (tier <= 0) return HORIZON_BINS_LOW;
  if (tier <= 1) return HORIZON_BINS_MEDIUM;
  if (tier <= 2) return HORIZON_BINS_HIGH;
  return HORIZON_BINS_ULTRA;
}

export function createHorizon(binCount: number): Horizon {
  return {
    bins: new Float32Array(binCount),
    dist: new Float32Array(binCount),
    binCount,
    yaw: 0, camX: 0, camY: 0, camZ: 0,
    valid: false,
  };
}

export function ensureHorizon(h: Horizon, binCount: number): Horizon {
  if (h.binCount === binCount) return h;
  h.bins = new Float32Array(binCount);
  h.dist = new Float32Array(binCount);
  h.binCount = binCount;
  h.valid = false;
  return h;
}

export function clearHorizon(h: Horizon, camX: number, camY: number, camZ: number, yaw: number): void {
  h.bins.fill(-Infinity);
  h.dist.fill(Infinity);
  h.camX = camX; h.camY = camY; h.camZ = camZ;
  h.yaw = yaw;
  h.valid = true;
}

export function invalidateHorizon(h: Horizon): void {
  h.valid = false;
}

const TWO_PI = Math.PI * 2;


function angleToBin(angle: number, yaw: number, binCount: number): number {
  // Continuous bin coordinate; caller normalizes to [0,binCount).
  const rel = angle - yaw;
  return ((rel + Math.PI) / TWO_PI) * binCount;
}

function horizDistanceSq(camX: number, camZ: number, x: number, z: number): number {
  const dx = x - camX, dz = z - camZ;
  return dx * dx + dz * dz;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Compute conservative angular coverage and elevation for an AABB occluder. */
export function occluderFromAABB(
  out: OccluderBlock,
  camX: number, camY: number, camZ: number,
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
): boolean {
  out.minX = minX; out.minY = minY; out.minZ = minZ;
  out.maxX = maxX; out.maxY = maxY; out.maxZ = maxZ;
  // nearest/farthest horizontal distance from camera to AABB (2D)
  const nx = clamp(camX, minX, maxX);
  const nz = clamp(camZ, minZ, maxZ);
  const nearSq = horizDistanceSq(camX, camZ, nx, nz);
  // farthest is one of the 4 corners
  const dx0 = minX - camX, dx1 = maxX - camX;
  const dz0 = minZ - camZ, dz1 = maxZ - camZ;
  const farSq = Math.max(dx0 * dx0 + dz0 * dz0, dx0 * dx0 + dz1 * dz1, dx1 * dx1 + dz0 * dz0, dx1 * dx1 + dz1 * dz1);
  out.nearDist = Math.sqrt(nearSq);
  out.farDist = Math.sqrt(farSq);
  // reject if camera is inside/too close or block is degenerate
  return out.farDist > 1e-3 && out.maxY > -Infinity;
}

/**
 * Shortest distance at which a ray with azimuth in [a0, a1] (narrower than half a turn, every such ray
 * crossing the rectangle) leaves it. Offsets are of the rectangle's sides from the camera.
 */
function shortestExit(a0: number, a1: number, dx0: number, dx1: number, dz0: number, dz1: number): number {
  const c0 = Math.cos(a0), s0 = Math.sin(a0);
  const c1 = Math.cos(a1), s1 = Math.sin(a1);
  // the steepest approach to each side within the interval, which may be square on to it
  const east = s0 <= 0 && s1 >= 0 && c0 > 0 ? 1 : Math.max(c0, c1);
  const west = s0 >= 0 && s1 <= 0 && c0 < 0 ? -1 : Math.min(c0, c1);
  const south = c0 >= 0 && c1 <= 0 && s0 > 0 ? 1 : Math.max(s0, s1);
  const north = c0 <= 0 && c1 >= 0 && s0 < 0 ? -1 : Math.min(s0, s1);
  let exit = Infinity;
  if (east > 1e-9) exit = Math.min(exit, dx1 / east);
  if (west < -1e-9) exit = Math.min(exit, dx0 / west);
  if (south > 1e-9) exit = Math.min(exit, dz1 / south);
  if (north < -1e-9) exit = Math.min(exit, dz0 / north);
  return exit;
}

/**
 * Raise horizon bins covered by this occluder, whose whole footprint must be solid ground no lower than `minY`.
 * Only raises bins fully covered by the block's angular span. Ground above the camera blocks every
 * sight line up to minY over farDist; ground below it only those that dip under minY before leaving
 * the footprint, so the bound there uses the shortest exit distance within the bin.
 */
export function insertOccluder(h: Horizon, b: OccluderBlock): void {
  if (!h.valid) return;
  const camX = h.camX, camY = h.camY, camZ = h.camZ;
  // If camera is inside the block horizontally, can't conservatively use it as occluder
  if (camX >= b.minX && camX <= b.maxX && camZ >= b.minZ && camZ <= b.maxZ) return;
  // If occluder is too close, skip (avoid near-plane instability)
  if (b.nearDist < 1) return;

  // Compute angular span of the block's 4 corners relative to yaw
  const a0 = Math.atan2(b.minZ - camZ, b.minX - camX);
  const a1 = Math.atan2(b.minZ - camZ, b.maxX - camX);
  const a2 = Math.atan2(b.maxZ - camZ, b.minX - camX);
  const a3 = Math.atan2(b.maxZ - camZ, b.maxX - camX);

  // Find min/max relative angle by unwrapping around the centroid angle
  const ac = Math.atan2((b.minZ + b.maxZ) * 0.5 - camZ, (b.minX + b.maxX) * 0.5 - camX);
  let minA = Infinity, maxA = -Infinity;
  let da = a0 - ac; da = ((da % TWO_PI) + TWO_PI + Math.PI) % TWO_PI - Math.PI; let v = ac + da; if (v < minA) minA = v; if (v > maxA) maxA = v;
  da = a1 - ac; da = ((da % TWO_PI) + TWO_PI + Math.PI) % TWO_PI - Math.PI; v = ac + da; if (v < minA) minA = v; if (v > maxA) maxA = v;
  da = a2 - ac; da = ((da % TWO_PI) + TWO_PI + Math.PI) % TWO_PI - Math.PI; v = ac + da; if (v < minA) minA = v; if (v > maxA) maxA = v;
  da = a3 - ac; da = ((da % TWO_PI) + TWO_PI + Math.PI) % TWO_PI - Math.PI; v = ac + da; if (v < minA) minA = v; if (v > maxA) maxA = v;
  // Only bins lying wholly inside the span are covered.
  const count = h.binCount;
  const binWidth = TWO_PI / count;
  const first = Math.ceil(angleToBin(minA, h.yaw, count));
  const last = Math.floor(angleToBin(maxA, h.yaw, count)) - 1;
  // guard against huge spans (shouldn't happen for AABBs not containing camera)
  if (last < first || last - first >= count / 2) return;

  const rise = b.minY - camY;
  // Conservative depth: only claim the occluder is in front up to its farthest point,
  // so a deep AABB cannot hide candidates that overlap its depth range.
  const frontDist = b.farDist;

  for (let k = first; k <= last; k++) {
    let reach = b.farDist;
    if (rise < 0) {
      const from = h.yaw - Math.PI + k * binWidth;
      reach = shortestExit(from, from + binWidth, b.minX - camX, b.maxX - camX, b.minZ - camZ, b.maxZ - camZ);
    }
    const elevation = rise / reach;
    const i = ((k % count) + count) % count;
    if (elevation > h.bins[i]) {
      h.bins[i] = elevation;
      h.dist[i] = frontDist;
    }
  }
}

export interface OcclusionQuery {
  /** Highest elevation angle of the candidate (maxY at nearest distance). */
  elevation: number;
  /** Nearest horizontal distance of candidate. */
  nearDist: number;
  minAngle: number;
  maxAngle: number;
  occluded: boolean;
  uncertain: boolean;
}

/**
 * Test if a candidate AABB is fully occluded by the horizon.
 * Conservative: returns occluded only when candidate's highest projected extent lies beneath
 * every covered bin AND the occluder is strictly nearer.
 * Returns uncertain when bins are not covered or candidate crosses edge cases.
 */
export function queryOcclusion(
  h: Horizon,
  camX: number, camY: number, camZ: number,
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
  out?: OcclusionQuery,
): OcclusionQuery {
  const r = out ?? { elevation: 0, nearDist: 0, minAngle: 0, maxAngle: 0, occluded: false, uncertain: true };
  r.occluded = false;
  r.uncertain = true;
  if (!h.valid) return r;

  // Candidate must be strictly farther than occluder for each bin.
  const nx = clamp(camX, minX, maxX);
  const nz = clamp(camZ, minZ, maxZ);
  const nearSq = horizDistanceSq(camX, camZ, nx, nz);
  const nearDist = Math.sqrt(nearSq);
  r.nearDist = nearDist;
  if (nearDist < 1e-3) return r; // camera inside or on candidate

  // Highest projected extent of candidate: its top at the nearest distance when above the camera,
  // at the farthest when below it (a downward sight line is shallowest to the far edge).
  const rise = maxY - camY;
  const reach = rise >= 0 ? nearDist : Math.hypot(Math.max(camX - minX, maxX - camX), Math.max(camZ - minZ, maxZ - camZ));
  const elevation = rise / reach;
  r.elevation = elevation;

  // Angular span
  const a0 = Math.atan2(minZ - camZ, minX - camX);
  const a1 = Math.atan2(minZ - camZ, maxX - camX);
  const a2 = Math.atan2(maxZ - camZ, minX - camX);
  const a3 = Math.atan2(maxZ - camZ, maxX - camX);
  const ac = Math.atan2((minZ + maxZ) * 0.5 - camZ, (minX + maxX) * 0.5 - camX);
  let minA = Infinity, maxA = -Infinity;
  let da = a0 - ac; da = ((da % TWO_PI) + TWO_PI + Math.PI) % TWO_PI - Math.PI; let v = ac + da; if (v < minA) minA = v; if (v > maxA) maxA = v;
  da = a1 - ac; da = ((da % TWO_PI) + TWO_PI + Math.PI) % TWO_PI - Math.PI; v = ac + da; if (v < minA) minA = v; if (v > maxA) maxA = v;
  da = a2 - ac; da = ((da % TWO_PI) + TWO_PI + Math.PI) % TWO_PI - Math.PI; v = ac + da; if (v < minA) minA = v; if (v > maxA) maxA = v;
  da = a3 - ac; da = ((da % TWO_PI) + TWO_PI + Math.PI) % TWO_PI - Math.PI; v = ac + da; if (v < minA) minA = v; if (v > maxA) maxA = v;
  r.minAngle = minA;
  r.maxAngle = maxA;

  const count = h.binCount;
  const binWidth = TWO_PI / count;
  // For candidate, we need to cover all bins the candidate touches (expand by half bin to be safe)
  const outerMin = minA - binWidth * 0.5;
  const outerMax = maxA + binWidth * 0.5;
  const b0 = angleToBin(outerMin, h.yaw, count);
  const b1 = angleToBin(outerMax, h.yaw, count);
  let i = ((Math.floor(b0) % count) + count) % count;
  const end = ((Math.floor(b1) % count) + count) % count;
  const span = ((end - i) % count + count) % count;
  if (span > count / 2) return r;

  let covered = false;
  for (let guard = 0; guard <= span; guard++) {
    covered = true;
    const hor = h.bins[i];
    const od = h.dist[i];
    // Bin must have been raised by an occluder, occluder must be strictly nearer,
    // and candidate's highest point must be below horizon.
    if (!(od < nearDist && elevation < hor)) return r;
    if (i === end) break;
    i = (i + 1) % count;
  }

  if (!covered) return r;
  r.occluded = true;
  r.uncertain = false;
  return r;
}

/** Whether the camera jumped or swung so far since the last build that past hidden results mean nothing. */
export function horizonNeedsReset(h: Horizon, camX: number, camY: number, camZ: number, yaw: number, moveThreshold = 8, yawThreshold = Math.PI / 6): boolean {
  if (!h.valid) return true;
  const dx = camX - h.camX, dy = camY - h.camY, dz = camZ - h.camZ;
  if (dx * dx + dy * dy + dz * dz > moveThreshold * moveThreshold) return true;
  let dyaw = yaw - h.yaw;
  dyaw = ((dyaw % TWO_PI) + TWO_PI + Math.PI) % TWO_PI - Math.PI;
  return Math.abs(dyaw) > yawThreshold;
}
