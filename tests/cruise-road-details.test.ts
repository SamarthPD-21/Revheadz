import { afterEach, expect, it, vi } from "vitest";
import { Group, InstancedMesh, Matrix4, Mesh, Vector3 } from "three";
import { RoadDetails } from "../components/cruise/roadDetails";
import { type RoadPoint } from "../lib/cruise/road";

const at = (s: number): RoadPoint => ({ x: s, y: s * 0.05, z: 0, heading: 0, curvature: 1 / 80, grade: 0.05, bank: 0.04, s, halfWidth: 4.2 });

afterEach(() => vi.unstubAllGlobals());

it("instances banked joints and strips, shares assets, and places kilometre signs once at chunk boundaries", () => {
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => ({ fillRect() {}, fillText() {} }) }) });
  const details = new RoadDetails(8);
  const a = new Group(), b = new Group();
  details.build(a, 900, 1000, at, () => true);
  details.build(b, 1000, 1100, at, () => true);
  expect(a.children.some(o => o.name === "kilometre signs")).toBe(false);
  expect(b.children.filter(o => o.name === "kilometre signs")).toHaveLength(1);
  const joints = a.getObjectByName("expansion joints") as InstancedMesh;
  const strips = a.getObjectByName("bend rumble strips") as InstancedMesh;
  expect(joints.count).toBe(4);
  expect(strips.count).toBe(125);
  expect(joints.geometry).toBe(strips.geometry);
  expect(joints.geometry).toBe((b.getObjectByName("expansion joints") as InstancedMesh).geometry);
  const m = new Matrix4();
  joints.getMatrixAt(0, m);
  const across = new Vector3(1, 0, 0).transformDirection(m);
  const along = new Vector3(0, 0, 1).transformDirection(m);
  expect(across.y / across.z).toBeCloseTo(-0.04, 3);
  expect(along.y / along.x).toBeCloseTo(0.05, 4);
  const position = new Vector3().setFromMatrixPosition(m);
  expect(position.x % 24).toBe(0);
  expect(position.y).toBeCloseTo(position.x * 0.05 + 0.008);
  const sign = b.getObjectByName("kilometre signs") as Mesh;
  expect(sign.geometry.getAttribute("position").count).toBe(12);
  for (const group of [a, b]) group.traverse(o => {
    if (o instanceof InstancedMesh) o.dispose();
    else if (o instanceof Mesh) o.geometry.dispose();
  });
  details.dispose();
});

it("builds occasional highway gantries and omits bridge joints on ordinary ground", () => {
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => ({ fillRect() {}, fillText() {} }) }) });
  const details = new RoadDetails(4);
  const group = new Group();
  details.build(group, 1200, 1300, s => ({ ...at(s), halfWidth: 7.8, curvature: 0 }), () => false);
  expect(group.getObjectByName("expansion joints")).toBeUndefined();
  expect(group.getObjectByName("bend rumble strips")).toBeUndefined();
  expect((group.getObjectByName("distance markers and gantries") as InstancedMesh).count).toBe(3);
  expect(group.getObjectByName("kilometre signs")).toBeDefined();
  group.traverse(o => {
    if (o instanceof InstancedMesh) o.dispose();
    else if (o instanceof Mesh) o.geometry.dispose();
  });
  details.dispose();
});
