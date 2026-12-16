import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { uploadUsed } from "../lib/cruise/uploadRange";

describe("uploadUsed", () => {
  it("limits the upload to the used items", () => {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(100), 1);
    uploadUsed(a, 7);
    expect(a.updateRanges).toEqual([{ start: 0, count: 7 }]);
    expect(a.version).toBe(1);
    uploadUsed(a, 3);
    expect(a.updateRanges).toEqual([{ start: 0, count: 3 }]);
  });
  it("scales by item size and skips empty uploads", () => {
    const a = new THREE.InstancedBufferAttribute(new Float32Array(300), 3);
    uploadUsed(a, 4);
    expect(a.updateRanges).toEqual([{ start: 0, count: 12 }]);
    const v = a.version;
    uploadUsed(a, 0);
    expect(a.updateRanges).toEqual([]);
    expect(a.version).toBe(v);
  });
});
