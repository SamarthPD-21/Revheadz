import type * as THREE from "three";

const ranges = new WeakMap<THREE.BufferAttribute, { start: number; count: number }>();

function mark(attr: THREE.BufferAttribute, start: number, count: number): void {
  let range = ranges.get(attr);
  if (!range) {
    range = { start, count };
    ranges.set(attr, range);
  }
  range.start = start;
  range.count = count;
  attr.clearUpdateRanges();
  if (count > 0) {
    attr.updateRanges.push(range);
    attr.needsUpdate = true;
  }
}

/** Flag only the first `used` items of a buffer attribute for GPU upload. */
export function uploadUsed(attr: THREE.BufferAttribute, used: number): void {
  mark(attr, 0, used * attr.itemSize);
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
  mark(attr, start, end - start);
}
