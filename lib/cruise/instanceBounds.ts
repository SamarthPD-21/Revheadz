/** Box round the instances of one instanced mesh, in the mesh's own space, free of three.js. */

export interface InstanceBounds {
  minX: number; minY: number; minZ: number;
  maxX: number; maxY: number; maxZ: number;
  /** What the box was worked out from. */
  count: number;
  version: number;
}

export function createInstanceBounds(): InstanceBounds {
  return { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0, count: -1, version: -1 };
}

/**
 * Works the box out again if the matrices were rewritten (`version`) or the count changed. `sphere`
 * bounds the model: its centre may stand well off the instance origin, as a pole's does.
 */
export function refreshInstanceBounds(
  out: InstanceBounds, matrices: ArrayLike<number>, count: number, version: number,
  sphere: { center: { x: number; y: number; z: number }; radius: number },
): InstanceBounds {
  if (out.count === count && out.version === version) return out;
  const { x, y, z } = sphere.center;
  out.minX = out.minY = out.minZ = Infinity;
  out.maxX = out.maxY = out.maxZ = -Infinity;
  for (let i = 0, o = 0; i < count; i++, o += 16) {
    const cx = matrices[o] * x + matrices[o + 4] * y + matrices[o + 8] * z + matrices[o + 12];
    const cy = matrices[o + 1] * x + matrices[o + 5] * y + matrices[o + 9] * z + matrices[o + 13];
    const cz = matrices[o + 2] * x + matrices[o + 6] * y + matrices[o + 10] * z + matrices[o + 14];
    const r = sphere.radius * Math.max(
      Math.hypot(matrices[o], matrices[o + 1], matrices[o + 2]),
      Math.hypot(matrices[o + 4], matrices[o + 5], matrices[o + 6]),
      Math.hypot(matrices[o + 8], matrices[o + 9], matrices[o + 10]),
    );
    if (cx - r < out.minX) out.minX = cx - r;
    if (cx + r > out.maxX) out.maxX = cx + r;
    if (cy - r < out.minY) out.minY = cy - r;
    if (cy + r > out.maxY) out.maxY = cy + r;
    if (cz - r < out.minZ) out.minZ = cz - r;
    if (cz + r > out.maxZ) out.maxZ = cz + r;
  }
  out.count = count;
  out.version = version;
  return out;
}
