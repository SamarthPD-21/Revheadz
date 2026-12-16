import type * as THREE from "three";

/** Flag only the first `used` items of a buffer attribute for GPU upload. */
export function uploadUsed(attr: THREE.BufferAttribute, used: number): void {
  attr.clearUpdateRanges();
  if (used > 0) attr.addUpdateRange(0, used * attr.itemSize);
  attr.needsUpdate = used > 0;
}
