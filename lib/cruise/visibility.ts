export type CullResult = "inside" | "outside" | "intersect";

export interface Plane {
  nx: number; ny: number; nz: number; d: number;
}

export interface Frustum {
  planes: [Plane, Plane, Plane, Plane, Plane, Plane];
}

export function makeFrustum(): Frustum {
  return { planes: [{ nx: 0, ny: 0, nz: 0, d: 0 }, { nx: 0, ny: 0, nz: 0, d: 0 }, { nx: 0, ny: 0, nz: 0, d: 0 }, { nx: 0, ny: 0, nz: 0, d: 0 }, { nx: 0, ny: 0, nz: 0, d: 0 }, { nx: 0, ny: 0, nz: 0, d: 0 }] };
}

function setPlane(p: Plane, nx: number, ny: number, nz: number, d: number): void {
  const len = Math.hypot(nx, ny, nz) || 1;
  p.nx = nx / len; p.ny = ny / len; p.nz = nz / len; p.d = d / len;
}

/** Extracts 6 frustum planes from a projection*view matrix (column-major, like THREE.Matrix4.elements). */
export function extractFrustumPlanes(m: ArrayLike<number>, out: Frustum = makeFrustum()): Frustum {
  const m0 = m[0], m1 = m[1], m2 = m[2], m3 = m[3];
  const m4 = m[4], m5 = m[5], m6 = m[6], m7 = m[7];
  const m8 = m[8], m9 = m[9], m10 = m[10], m11 = m[11];
  const m12 = m[12], m13 = m[13], m14 = m[14], m15 = m[15];
  const p = out.planes;
  setPlane(p[0], m3 + m0, m7 + m4, m11 + m8, m15 + m12); // left
  setPlane(p[1], m3 - m0, m7 - m4, m11 - m8, m15 - m12); // right
  setPlane(p[2], m3 + m1, m7 + m5, m11 + m9, m15 + m13); // bottom
  setPlane(p[3], m3 - m1, m7 - m5, m11 - m9, m15 - m13); // top
  setPlane(p[4], m3 + m2, m7 + m6, m11 + m10, m15 + m14); // near
  setPlane(p[5], m3 - m2, m7 - m6, m11 - m10, m15 - m14); // far
  return out;
}

export function classifySphere(planes: readonly Plane[], x: number, y: number, z: number, r: number): CullResult {
  let inside = true;
  for (let i = 0; i < planes.length; i++) {
    const p = planes[i];
    const d = p.nx * x + p.ny * y + p.nz * z + p.d;
    if (d < -r) return "outside";
    if (d < r) inside = false;
  }
  return inside ? "inside" : "intersect";
}

export function classifyAABB(planes: readonly Plane[], minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): CullResult {
  let inside = true;
  for (let i = 0; i < planes.length; i++) {
    const p = planes[i];
    // positive vertex for plane normal
    const px = p.nx >= 0 ? maxX : minX;
    const py = p.ny >= 0 ? maxY : minY;
    const pz = p.nz >= 0 ? maxZ : minZ;
    if (p.nx * px + p.ny * py + p.nz * pz + p.d < 0) return "outside";
    const nx = p.nx >= 0 ? minX : maxX;
    const ny = p.ny >= 0 ? minY : maxY;
    const nz = p.nz >= 0 ? minZ : maxZ;
    if (p.nx * nx + p.ny * ny + p.nz * nz + p.d < 0) inside = false;
  }
  return inside ? "inside" : "intersect";
}

export interface ViewMasks {
  main: Frustum;
  shadow: Frustum;
  reflection: Frustum;
}

export function makeViewMasks(): ViewMasks {
  return { main: makeFrustum(), shadow: makeFrustum(), reflection: makeFrustum() };
}

/** Numbers in the key that `viewChanged` keeps: three views of six planes of four. */
export const VIEW_KEY_SIZE = 72;

/** Whether any of the three views differs from what `key` holds, and keeps the new planes in it. */
export function viewChanged(masks: ViewMasks, key: Float64Array): boolean {
  const main = keepPlanes(masks.main, key, 0);
  const shadow = keepPlanes(masks.shadow, key, 24);
  const reflection = keepPlanes(masks.reflection, key, 48);
  return main || shadow || reflection;
}

function keepPlanes(frustum: Frustum, key: Float64Array, at: number): boolean {
  let changed = false;
  for (let i = 0; i < 6; i++, at += 4) {
    const p = frustum.planes[i];
    if (key[at] === p.nx && key[at + 1] === p.ny && key[at + 2] === p.nz && key[at + 3] === p.d) continue;
    key[at] = p.nx; key[at + 1] = p.ny; key[at + 2] = p.nz; key[at + 3] = p.d;
    changed = true;
  }
  return changed;
}

export function copyMatrix16(dst: Float64Array, src: ArrayLike<number>): void {
  for (let i = 0; i < 16; i++) dst[i] = src[i];
}

export function sameMatrix16(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  for (let i = 0; i < 16; i++) if (a[i] !== b[i]) return false;
  return true;
}

export interface Bounds3 {
  minX: number; minY: number; minZ: number;
  maxX: number; maxY: number; maxZ: number;
}

export function emptyBounds(out: Bounds3 = { minX: Infinity, minY: Infinity, minZ: Infinity, maxX: -Infinity, maxY: -Infinity, maxZ: -Infinity }): Bounds3 {
  out.minX = out.minY = out.minZ = Infinity;
  out.maxX = out.maxY = out.maxZ = -Infinity;
  return out;
}

export function includePoint(b: Bounds3, x: number, y: number, z: number): void {
  if (x < b.minX) b.minX = x; if (x > b.maxX) b.maxX = x;
  if (y < b.minY) b.minY = y; if (y > b.maxY) b.maxY = y;
  if (z < b.minZ) b.minZ = z; if (z > b.maxZ) b.maxZ = z;
}

export function includeSphere(b: Bounds3, x: number, y: number, z: number, r: number): void {
  if (x - r < b.minX) b.minX = x - r; if (x + r > b.maxX) b.maxX = x + r;
  if (y - r < b.minY) b.minY = y - r; if (y + r > b.maxY) b.maxY = y + r;
  if (z - r < b.minZ) b.minZ = z - r; if (z + r > b.maxZ) b.maxZ = z + r;
}

export function expandBounds(b: Bounds3, m: number): void {
  if (b.minX > b.maxX) return;
  b.minX -= m; b.minY -= m; b.minZ -= m;
  b.maxX += m; b.maxY += m; b.maxZ += m;
}

export function boundsValid(b: Bounds3): boolean {
  return b.minX <= b.maxX && b.minY <= b.maxY && b.minZ <= b.maxZ;
}

export function classifyBounds(planes: readonly Plane[], b: Bounds3): CullResult {
  if (!boundsValid(b)) return "outside";
  return classifyAABB(planes, b.minX, b.minY, b.minZ, b.maxX, b.maxY, b.maxZ);
}

/** Reuse-oriented sphere test from bounds center/radius. */
export function sphereFromBounds(b: Bounds3, out: { x: number; y: number; z: number; r: number }): { x: number; y: number; z: number; r: number } {
  out.x = (b.minX + b.maxX) * 0.5;
  out.y = (b.minY + b.maxY) * 0.5;
  out.z = (b.minZ + b.maxZ) * 0.5;
  const dx = b.maxX - out.x, dy = b.maxY - out.y, dz = b.maxZ - out.z;
  out.r = Math.sqrt(dx * dx + dy * dy + dz * dz);
  return out;
}
