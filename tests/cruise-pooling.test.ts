import { expect, it, vi } from "vitest";
import * as THREE from "three";
import { BufferPool } from "../lib/cruise/streaming";
import { uploadSpan } from "../lib/cruise/uploadRange";
import { publishGeometry, streamGeometry } from "../components/cruise/streamGeometry";

it("bounds prewarmed storage and rejects duplicate or foreign releases", () => {
  const drop = vi.fn();
  const pool = new BufferPool(() => new Float32Array(12), drop, 2);
  pool.prewarm(1);
  const first = pool.acquire();
  expect(() => pool.acquire()).toThrow();
  expect(() => pool.prewarm(3)).toThrow();
  pool.prewarm();
  const other = pool.acquire();
  expect(pool.peak).toBe(2);
  pool.release(first);
  expect(() => pool.release(first)).toThrow();
  expect(() => pool.release(new Float32Array(12))).toThrow();
  expect(pool.acquire()).toBe(first);
  expect(pool.created).toBe(2);
  pool.release(first);
  pool.dispose();
  pool.release(other);
  expect(drop).toHaveBeenCalledTimes(2);
  expect(pool.active).toBe(0);
  expect(() => pool.acquire()).toThrow();
});

it("shrinks bounds and draw ranges without replacing storage or uploading unused tails", () => {
  const geo = streamGeometry(6, { position: 3, normal: 3 }, 6);
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const storage = pos.array;
  pos.setXYZ(5, 100, 0, 0);
  geo.index!.array.set([0, 1, 2, 3, 4, 5]);
  publishGeometry(geo, 6, 6);
  expect(geo.boundingSphere!.radius).toBe(50);
  publishGeometry(geo, 3, 3);
  expect(geo.boundingSphere!.radius).toBe(0);
  expect(geo.drawRange.count).toBe(3);
  expect(pos.array).toBe(storage);
  expect(pos.updateRanges).toEqual([{ start: 0, count: 9 }]);
  publishGeometry(geo, 0, 0);
  expect(geo.drawRange.count).toBe(0);
  expect(pos.updateRanges).toEqual([]);
  expect(() => publishGeometry(geo, 7)).toThrow();
  geo.dispose();
});

it("merges pending spans and reuses the range after upload", () => {
  const attr = new THREE.BufferAttribute(new Float32Array(30), 3);
  uploadSpan(attr, 4, 6);
  const range = attr.updateRanges[0];
  uploadSpan(attr, 1, 3);
  expect(attr.updateRanges).toEqual([{ start: 3, count: 15 }]);
  attr.clearUpdateRanges();
  uploadSpan(attr, 8, 9);
  expect(attr.updateRanges[0]).toBe(range);
  expect(range).toEqual({ start: 24, count: 3 });
});
