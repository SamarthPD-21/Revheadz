import { afterEach, expect, it, vi } from "vitest";
import { Group, InstancedMesh, Matrix4, Mesh, Vector3, type MeshStandardMaterial, type WebGLProgramParametersWithUniforms } from "three";
import { RoadDetails, RoadsideDecor, showDecor } from "../components/cruise/roadDetails";
import { SurfaceDetail } from "../components/cruise/surfaceTextures";
import { type RoadsideProp } from "../lib/cruise/roadsideProps";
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

it("lays decoration into shared, reused batches with cheaper far shapes and conservative bounds", () => {
  const decor = new RoadsideDecor();
  const reserved = decor.pooled;
  const prop = (s: number): RoadsideProp => ({ family: "stones", s, x: s, y: 1, z: 7, pitch: 0, yaw: 0, roll: 0, spin: 0.4, scale: 1.1, height: 0.9, color: [0.9, 0.8, 0.7] });
  const a = new Group(), b = new Group();
  const first = decor.build(a, 0, 100, [prop(10), prop(90)]);
  decor.build(b, 100, 200, [prop(120)]);
  const mesh = a.getObjectByName("verge stones") as InstancedMesh;
  const distant = a.getObjectByName("distant verge stones") as InstancedMesh;
  const other = b.getObjectByName("verge stones") as InstancedMesh;
  expect(a.getObjectByName("drainage grates")).toBeUndefined();
  expect([mesh.visible, distant.visible]).toEqual([false, false]);
  expect(mesh.material).toBe(other.material);
  expect(distant.material).toBe(other.material);
  expect(mesh.geometry).toBe(other.geometry);
  expect(mesh.instanceColor).toBeTruthy();
  expect(distant.geometry.getAttribute("position").count).toBeLessThan(mesh.geometry.getAttribute("position").count);
  const x = (m: InstancedMesh) => {
    const matrix = new Matrix4();
    return m.visible ? Array.from({ length: m.count }, (_, i) => (m.getMatrixAt(i, matrix), matrix.elements[12])) : [];
  };
  showDecor(first, 5, 1);
  expect([x(mesh), x(distant)]).toEqual([[10], [90]]);
  showDecor(first, 50, 1);
  expect([x(mesh), x(distant)]).toEqual([[10, 90], []]);
  // behind the car the same limits apply
  showDecor(first, 100, 1);
  expect([x(mesh), x(distant)]).toEqual([[90], [10]]);
  showDecor(first, 150, 1);
  expect([x(mesh), x(distant)]).toEqual([[90], []]);
  showDecor(first, 50, 0);
  expect([x(mesh), x(distant)]).toEqual([[], []]);
  for (const sphere of [mesh.boundingSphere!, distant.boundingSphere!]) {
    expect(sphere.containsPoint(new Vector3(10, 1, 7))).toBe(true);
    expect(sphere.containsPoint(new Vector3(90, 1, 7))).toBe(true);
  }
  decor.release(first);
  expect(a.children).toHaveLength(0);
  const again = decor.build(new Group(), 200, 300, [prop(250)]);
  expect(again[0].near).toBe(mesh);
  showDecor(again, 250, 1);
  expect(mesh.count).toBe(1);
  expect(mesh.boundingSphere!.containsPoint(new Vector3(250, 1, 7))).toBe(true);
  expect(decor.created).toBe(reserved);
  expect(decor.pooled).toBe(reserved - 2);
  decor.release(again);
  decor.dispose();
  expect(b.children).toHaveLength(0);
  expect(decor.pooled).toBe(0);
});

it("gives the edge strips concrete and the frames galvanised detail, measured in metres on instances", () => {
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => ({ fillRect() {}, fillText() {} }) }) });
  const surface = new SurfaceDetail(4);
  surface.step(Infinity);
  const details = new RoadDetails(4, undefined, surface);
  const group = new Group();
  details.build(group, 900, 1100, at, () => true);
  const compile = (name: string) => {
    const material = (group.getObjectByName(name) as InstancedMesh).material as MeshStandardMaterial;
    const shader = { uniforms: {} as Record<string, { value: unknown }>, vertexShader: "#include <common>\n#include <begin_vertex>", fragmentShader: "#include <common>\n#include <roughnessmap_fragment>\n#include <normal_fragment_maps>" };
    material.onBeforeCompile(shader as unknown as WebGLProgramParametersWithUniforms, undefined as never);
    return shader;
  };
  const [, concrete, metal] = surface.textures();
  const strips = compile("bend rumble strips");
  expect(strips.uniforms.uSurfaceDetail.value).toBe(concrete);
  expect(strips.vertexShader).toContain("instanceMatrix[2]");
  expect(compile("distance markers and gantries").uniforms.uSurfaceDetail.value).toBe(metal);
  expect(compile("expansion joints").uniforms.uSurfaceDetail).toBeUndefined();
  group.traverse(o => {
    if (o instanceof InstancedMesh) o.dispose();
    else if (o instanceof Mesh) o.geometry.dispose();
  });
  details.dispose();
  surface.dispose();
});
