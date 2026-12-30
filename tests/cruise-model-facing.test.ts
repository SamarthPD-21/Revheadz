import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { loadCarModel } from "../components/cruise/carGltf";
import { MODELS, turnedPartName } from "../lib/cruise/models";
import { getVehicle } from "../lib/vehicles";

const { loadAsync } = vi.hoisted(() => ({ loadAsync: vi.fn<(url: string) => Promise<{ scene: unknown }>>() }));

vi.mock("three/examples/jsm/loaders/GLTFLoader.js", () => ({
  GLTFLoader: class {
    loadAsync = loadAsync;
    setDRACOLoader() {}
    setMeshoptDecoder() {}
  },
}));
vi.mock("three/examples/jsm/loaders/DRACOLoader.js", () => ({
  DRACOLoader: class {
    setDecoderPath() {}
    preload() {}
  },
}));

interface Gltf {
  scenes: { nodes: number[] }[];
  nodes: { name?: string; mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[] }[];
  meshes: { primitives: { material: number; attributes: { POSITION: number } }[] }[];
  materials: { name?: string }[];
  accessors: { min: number[]; max: number[] }[];
}

/** The file's own node tree, with each mesh stood in for by the box round it (no Draco decoder needed). */
function boxScene(url: string): THREE.Group {
  const file = readFileSync(join(__dirname, "..", "public", url.split("?")[0]));
  const gltf = JSON.parse(file.toString("utf8", 20, 20 + file.readUInt32LE(12))) as Gltf;
  const materials = gltf.materials.map((m) => new THREE.MeshStandardMaterial({ name: m.name }));
  const build = (index: number): THREE.Object3D => {
    const node = gltf.nodes[index];
    const out = new THREE.Group();
    out.name = node.name ?? "";
    if (node.matrix) new THREE.Matrix4().fromArray(node.matrix).decompose(out.position, out.quaternion, out.scale);
    if (node.translation) out.position.fromArray(node.translation);
    if (node.rotation) out.quaternion.fromArray(node.rotation);
    if (node.scale) out.scale.fromArray(node.scale);
    for (const primitive of node.mesh === undefined ? [] : gltf.meshes[node.mesh].primitives) {
      const { min, max } = gltf.accessors[primitive.attributes.POSITION];
      const geometry = new THREE.BoxGeometry(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
      geometry.translate((max[0] + min[0]) / 2, (max[1] + min[1]) / 2, (max[2] + min[2]) / 2);
      out.add(new THREE.Mesh(geometry, materials[primitive.material]));
    }
    for (const child of node.children ?? []) out.add(build(child));
    return out;
  };
  const scene = new THREE.Group();
  for (const index of gltf.scenes[0].nodes) scene.add(build(index));
  return scene;
}

beforeAll(() => {
  const context = { createRadialGradient: () => ({ addColorStop() {} }), fillRect() {} };
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) });
  loadAsync.mockImplementation(async (url) => ({ scene: boxScene(url) }));
});

afterAll(() => {
  vi.unstubAllGlobals();
});

async function load(id: string) {
  const vehicle = getVehicle(id);
  if (!vehicle) throw new Error(`no vehicle ${id}`);
  const car = await loadCarModel(vehicle);
  if (!car) throw new Error(`no model for ${id}`);
  car.root.updateMatrixWorld(true);
  return car;
}

describe("which way the authored models drive", () => {
  it("renames wheels and calipers diagonally when a model is turned round", () => {
    expect(turnedPartName("wheel_FL")).toBe("wheel_RR");
    expect(turnedPartName("wheel_RL_mesh")).toBe("wheel_FR_mesh");
    expect(turnedPartName("brake_FR")).toBe("brake_RL");
    expect(turnedPartName("Headlights_Glass")).toBe("Headlights_Glass");
  });

  it.each(Object.keys(MODELS))("has the steered front wheels ahead of the rear ones: %s", async (id) => {
    const car = await load(id);
    const front = car.wheels.filter((wheel) => wheel.front);
    const rear = car.wheels.filter((wheel) => !wheel.front);
    expect(front.length).toBeGreaterThan(0);
    expect(rear.length).toBeGreaterThan(0);
    expect(Math.min(...front.map((w) => w.node.position.x))).toBeGreaterThan(Math.max(...rear.map((w) => w.node.position.x)));
    for (const wheel of car.wheels) {
      // +z is the car's right
      const side = /^wheel_?[fr]([lr])/i.exec(wheel.node.name)?.[1].toUpperCase();
      if (MODELS[id].swapWheelNames && car.wheels.length === 4) expect(Math.sign(wheel.node.position.z), wheel.node.name).toBe(side === "R" ? 1 : -1);
    }
    car.dispose();
  }, 60_000);

  it.each(["ferrari_f2004", "gp_racer", "ninja_h2", "vtwin_cruiser"])("is turned, with its exhausts behind the middle: %s", async (id) => {
    expect(MODELS[id].yawDeg).toBe(180);
    const car = await load(id);
    for (const outlet of car.exhausts) {
      expect(outlet.position.x).toBeLessThan(car.length / 2);
      expect(outlet.direction.x).toBeLessThan(0);
    }
    car.dispose();
  }, 60_000);

  it.each(["ninja_h2", "panigale_v4", "superbike_i4", "vtwin_cruiser"])("lights the headlamp ahead of the middle: %s", async (id) => {
    const car = await load(id);
    expect(car.headlights.length).toBeGreaterThan(0);
    for (const lamp of car.headlights) expect(lamp.x).toBeGreaterThan(car.length / 2);
    car.dispose();
  }, 60_000);
});
