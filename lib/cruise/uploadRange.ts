import type * as THREE from "three";

/** Flag only the first `used` items of a buffer attribute for GPU upload. */
export function uploadUsed(attr: THREE.BufferAttribute, used: number): void {
  attr.clearUpdateRanges();
  if (used > 0) attr.addUpdateRange(0, used * attr.itemSize);
  attr.needsUpdate = used > 0;
}

/** Flag items [from, to) for upload, merged with any range the renderer has not uploaded yet. */
export function uploadSpan(attr: THREE.BufferAttribute, from: number, to: number): void {
  if (to <= from) return;
  let start = from * attr.itemSize;
  let end = to * attr.itemSize;
  for (const r of attr.updateRanges) {
    start = Math.min(start, r.start);
    end = Math.max(end, r.start + r.count);
  }
  attr.clearUpdateRanges();
  attr.addUpdateRange(start, end - start);
  attr.needsUpdate = true;
}
