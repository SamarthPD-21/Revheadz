/** @vitest-environment node */
import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import { createHash } from "crypto";
import { BufferGeometry, Float32BufferAttribute, Mesh, MeshStandardMaterial } from "three";
import {
  dequantizePositions,
  dequantizeUvs,
  measureAttributeBytes,
  packBufferGeometry,
  packRigidObject,
  quantizeNormals,
  quantizePositions,
  quantizeUnitColors,
  quantizeUvs,
} from "../lib/cruise/meshPacking";
import { publishGeometry, restoreStreamGeometry, streamGeometry } from "../components/cruise/streamGeometry";

const PROTECTED = [
  "public/vehicles/audi_r8_v10/model.glb",
  "public/vehicles/bugatti_chiron/model.glb",
  "public/vehicles/mustang_gt/model.glb",
  "public/vehicles/rx7_fd/model.glb",
  "public/vehicles/skyline_r34/model.glb",
];

describe("mesh packing helpers", () => {
  it("round-trips position extrema and negative coordinates within tolerance", () => {
    const src = new Float32Array([
      -120.5, -4.25, 300.125,
      80.0, 12.0, -220.75,
      0, 0, 0,
      5.5, -0.01, 9.9,
    ]);
    const packed = quantizePositions(src, 3, 4);
    const decoded = dequantizePositions(packed.array, packed.decode, 3, 4);
    let maxErr = 0;
    for (let i = 0; i < src.length; i++) maxErr = Math.max(maxErr, Math.abs(decoded[i] - src[i]));
    expect(maxErr).toBeLessThanOrEqual(0.005);
    expect(packed.maxError).toBeLessThanOrEqual(0.005);
    expect(Array.from(packed.array.slice(0, 3))).toEqual([-32767, -32767, 32767]);
    expect(Array.from(packed.array.slice(3, 6))).toEqual([32767, 32767, -32767]);
  });

  it("handles degenerate ranges without NaNs", () => {
    const src = new Float32Array([2, -3, 4, 2, -3, 4]);
    const packed = quantizePositions(src, 3, 2);
    const decoded = dequantizePositions(packed.array, packed.decode, 3, 2);
    for (const v of decoded) expect(Number.isFinite(v)).toBe(true);
    expect(decoded[0]).toBeCloseTo(2, 5);
    expect(decoded[1]).toBeCloseTo(-3, 5);
    expect(decoded[2]).toBeCloseTo(4, 5);
  });

  it("keeps normal error below 0.5 degrees", () => {
    const src = new Float32Array([
      0, 1, 0,
      0.70710678, 0.70710678, 0,
      -0.3, 0.9, 0.31622777,
      0.1, -0.2, 0.97467943,
    ]);
    const packed = quantizeNormals(src, 3, 4);
    expect(packed.maxAngle).toBeLessThan((0.5 * Math.PI) / 180);
  });

  it("quantizes repeating UVs with stable decode", () => {
    const src = new Float32Array([0, 0, 1, 12.5, 0.2, 99.75, 0.8, -3.25]);
    const packed = quantizeUvs(src, 2, 4);
    const decoded = dequantizeUvs(packed.array, packed.scale, packed.offset, 2, 4);
    let maxErr = 0;
    for (let i = 0; i < src.length; i++) maxErr = Math.max(maxErr, Math.abs(decoded[i] - src[i]));
    expect(maxErr).toBeLessThan(0.01);
  });

  it("rejects out-of-range colors but packs unit colors", () => {
    expect(quantizeUnitColors(new Float32Array([0, 0.5, 1, 2]), 4, 1)).toBeNull();
    const packed = quantizeUnitColors(new Float32Array([0, 0.25, 0.5, 1]), 4, 1);
    expect(packed).not.toBeNull();
    expect(Array.from(packed!.array)).toEqual([0, 64, 128, 255]);
  });

  it("packs rigid geometry and preserves bounds while skipping unsupported geometry", () => {
    const geo = new BufferGeometry();
    geo.setAttribute("position", new Float32BufferAttribute([0, 0, 0, 10, 0, 0, 0, 5, 1], 3));
    geo.setAttribute("normal", new Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
    geo.setAttribute("color", new Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1], 3));
    geo.computeBoundingSphere();
    const before = measureAttributeBytes(geo);
    const stats = packBufferGeometry(geo);
    const after = measureAttributeBytes(geo);
    expect(stats.some((s) => s.kind === "position" && s.packed)).toBe(true);
    expect(after).toBeLessThan(before);
    expect(geo.userData.meshDecode).toBeTruthy();
    expect(geo.boundingSphere?.radius ?? 0).toBeGreaterThan(0);

    const skinned = new BufferGeometry();
    skinned.setAttribute("position", new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    skinned.setAttribute("skinIndex", new Float32BufferAttribute([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 4));
    skinned.setAttribute("skinWeight", new Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
    const skinnedBefore = measureAttributeBytes(skinned);
    expect(packBufferGeometry(skinned)).toHaveLength(0);
    expect(measureAttributeBytes(skinned)).toBe(skinnedBefore);
  });

  it("shares packed geometry for shared meshes and sets per-mesh decode", async () => {
    const { Group } = await import("three");
    const geo = new BufferGeometry();
    geo.setAttribute("position", new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 0, 1], 3));
    geo.setAttribute("normal", new Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
    const mat = new MeshStandardMaterial();
    const a = new Mesh(geo, mat);
    const b = new Mesh(geo, mat);
    const root = new Group();
    root.add(a, b);
    const report = packRigidObject(root);
    expect(report.packed).toBe(1);
    expect(report.skipped).toBe(0);
    expect(a.geometry).toBe(b.geometry);
    expect((a.geometry.userData.meshDecode as { scale: number[] }).scale.length).toBe(3);
  });

  it("keeps protected model files byte-identical", () => {
    const expected: Record<string, string> = {
      "public/vehicles/audi_r8_v10/model.glb": "24ddf795708fca9f9d538dafde6bd2c510f26941ba5dc628f5f42f33bad2b92d",
      "public/vehicles/bugatti_chiron/model.glb": "d71bece0e7749fff601d32f4903fd413ba7b821d113136006223c39245d3f9dd",
      "public/vehicles/mustang_gt/model.glb": "257d33f034e63e2cef01bd40b72d8d68a9d83bb0cee51d446dd059d6c5210059",
      "public/vehicles/rx7_fd/model.glb": "e3d6ca9f2a036db07c219d6abb6505c30d3284e8cff86eda15a411e4185cee82",
      "public/vehicles/skyline_r34/model.glb": "6c206fcccdcbd12d69a9efa10dadd5ae0d908f85c18d8ffc9cf698f4c8715a56",
    };
    for (const file of PROTECTED) {
      const bytes = readFileSync(file);
      const hash = createHash("sha256").update(bytes).digest("hex");
      expect(hash).toBe(expected[file]);
    }
  });

  it("restores packed geometry even when stream metadata is missing", () => {
    const geo = new BufferGeometry();
    geo.setAttribute("position", new Float32BufferAttribute([10, 1, 20, 12, 1, 23, 14, 1, 26], 3));
    geo.setAttribute("normal", new Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
    geo.setAttribute("color", new Float32BufferAttribute([1, 0.9, 0.8, 1, 0.9, 0.8, 1, 0.9, 0.8], 3));
    publishGeometry(geo, 3, 0, { pack: true, maxPositionError: 0.002 });
    expect(geo.attributes.position.array).toBeInstanceOf(Int16Array);

    restoreStreamGeometry(geo);
    expect(geo.attributes.position.array).toBeInstanceOf(Float32Array);
    expect(geo.attributes.normal.array).toBeInstanceOf(Float32Array);
    expect(geo.attributes.color.array).toBeInstanceOf(Float32Array);

    const pos = geo.attributes.position;
    pos.setXYZ(0, 100, 2, 200);
    pos.setXYZ(1, 102, 2, 203);
    pos.setXYZ(2, 104, 2, 206);
    publishGeometry(geo, 3, 0, { pack: true, maxPositionError: 0.002 });
    const decode = geo.userData.meshDecode as { offset: number[]; scale: number[] };
    const x = decode.offset[0] + (geo.attributes.position.getX(1) as number) * decode.scale[0];
    expect(Math.abs(x - 102)).toBeLessThanOrEqual(0.003);
  });

  it("rebuilds a packed road chunk geometry after recycle without corrupting positions", () => {
    const vertices = 6;
    const geo = streamGeometry(vertices, { position: 3, normal: 3, uv: 2, color: 3 });
    const idx = [0, 1, 2, 2, 3, 0, 3, 4, 5];
    geo.setIndex(idx);

    const fill = (offsetX: number, offsetY: number) => {
      for (const surface of [geo]) restoreStreamGeometry(surface);
      const pos = geo.attributes.position;
      const uv = geo.attributes.uv;
      const nor = geo.attributes.normal;
      const col = geo.attributes.color;
      for (let i = 0; i < vertices; i++) {
        const x = offsetX + i * 2;
        const y = offsetY + (i % 2) * 0.1;
        const z = 50 + i * 3;
        pos.setXYZ(i, x, y, z);
        uv.setXY(i, i / vertices, (offsetX + i) / 20);
        nor.setXYZ(i, 0, 1, 0);
        col.setXYZ(i, 1, 0.9, 0.8);
      }
      publishGeometry(geo, vertices, idx.length, { pack: true, maxPositionError: 0.002, positionStep: [1 / 256, 1 / 256, 1 / 256], origin: [offsetX, offsetY, 50] });
    };

    fill(100, 20);
    const decode1 = geo.userData.meshDecode as { offset: number[]; scale: number[] };
    expect(decode1.scale[0]).toBeGreaterThan(0);

    fill(400, -10);
    const decode2 = geo.userData.meshDecode as { offset: number[]; scale: number[] };
    expect(decode2.scale[0]).toBeGreaterThan(0);

    const pos = geo.attributes.position;
    expect(pos.array).toBeInstanceOf(Int16Array);
    const expectedX = [400, 402, 404, 406, 408, 410];
    for (let i = 0; i < vertices; i++) {
      const x = decode2.offset[0] + (pos.getX(i) as number) * decode2.scale[0];
      const y = decode2.offset[1] + (pos.getY(i) as number) * decode2.scale[1];
      const z = decode2.offset[2] + (pos.getZ(i) as number) * decode2.scale[2];
      expect(Math.abs(x - expectedX[i])).toBeLessThanOrEqual(0.003);
      expect(Math.abs(y - (-10 + (i % 2) * 0.1))).toBeLessThanOrEqual(0.003);
      expect(Math.abs(z - (50 + i * 3))).toBeLessThanOrEqual(0.003);
    }

    const box = geo.boundingBox!;
    expect(box).toBeTruthy();
    expect(box.min.x).toBeGreaterThan(395);
    expect(box.max.x).toBeLessThan(415);
    expect(geo.boundingSphere?.radius ?? 0).toBeGreaterThan(1);
    const center = geo.boundingSphere!.center;
    expect(center.x).toBeGreaterThan(400);
    expect(center.x).toBeLessThan(410);
  });
});
