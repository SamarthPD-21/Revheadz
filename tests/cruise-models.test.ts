import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Group, Vector3 } from "three";
import { mountWheel } from "../components/cruise/carModel";
import versions from "../lib/assets/versions.json";
import { MODELS } from "../lib/cruise/models";
import lampSurfaces from "../lib/cruise/lamp-surfaces.json";
import { vehicles } from "../lib/vehicles";
import { cardOf } from "../lib/vehicles/garage";

const root = join(__dirname, "..");
const MAX_MODEL_BYTES = 4_194_304;

describe("vehicle models and garage renders", () => {
  it("steers the hub and brake together while only the tyre and rim spin", () => {
    const root = new Group();
    const rotor = new Group();
    rotor.position.set(3, 0.36, 0.8);
    const tread = new Group();
    tread.position.set(0, 0.36, 0);
    rotor.add(tread);
    const { node, restY } = mountWheel(root, rotor, 0.36, true);
    const brake = new Group();
    brake.position.set(0.2, 0, 0);
    node.add(brake);
    const brakeOrigin = brake.getWorldPosition(new Vector3());
    rotor.rotation.z = -Math.PI / 2;
    expect(brake.getWorldPosition(new Vector3())).toEqual(brakeOrigin);
    expect(tread.getWorldPosition(new Vector3()).x).toBeCloseTo(3.36);
    node.rotation.y = -Math.PI / 4;
    expect(brake.getWorldPosition(new Vector3()).z).toBeGreaterThan(brakeOrigin.z);
    expect(restY).toBeCloseTo(0.36);
  });
  it("every vehicle has a registered model and a garage render", () => {
    for (const v of vehicles) {
      expect(MODELS[v.id], v.id).toBeDefined();
      const card = cardOf(v);
      expect(card, v.id).toBe(`/vehicles/${v.id}/card.webp?v=${versions[v.id as keyof typeof versions].card}`);
      expect(existsSync(join(root, "public", card!.split("?")[0])), v.id).toBe(true);
    }
  });

  it("every registered model is a GLB within the size limit", () => {
    for (const [id, m] of Object.entries(MODELS)) {
      const file = join(root, "public/vehicles", id, m.file);
      expect(existsSync(file), file).toBe(true);
      const model = readFileSync(file);
      const head = model.subarray(0, 4).toString("latin1");
      expect(head, file).toBe("glTF");
      expect(model.length, file).toBeLessThan(MAX_MODEL_BYTES);
    }
  });

  it("keeps the M4 and 370Z calipers separate from their spinning wheels", () => {
    for (const id of ["twin_turbo_i6", "synth_v6"]) {
      const model = readFileSync(join(root, "public/vehicles", id, MODELS[id].file));
      const { nodes } = JSON.parse(model.toString("utf8", 20, 20 + model.readUInt32LE(12))) as {
        nodes: { name?: string; children?: number[] }[];
      };
      const descendants = (index: number): number[] => (nodes[index].children ?? []).flatMap((child) => [child, ...descendants(child)]);
      for (const corner of ["FL", "FR", "RL", "RR"]) {
        const wheel = nodes.findIndex(({ name }) => name === `wheel_${corner}`);
        const brake = nodes.findIndex(({ name }) => name === `brake_${corner}`);
        expect(wheel, `${id} ${corner} wheel`).toBeGreaterThanOrEqual(0);
        expect(brake, `${id} ${corner} caliper`).toBeGreaterThanOrEqual(0);
        expect(descendants(wheel), `${id} ${corner} caliper must not spin`).not.toContain(brake);
      }
    }
  });

  it("every GLB has independent axles and working lamp geometry or fitted lens surfaces", () => {
    const fitted: Partial<Record<string, { head?: number[][]; tail?: number[][] }>> = lampSurfaces;
    for (const vehicle of vehicles) {
      const id = vehicle.id;
      const model = readFileSync(join(root, "public/vehicles", id, MODELS[id].file));
      const json = JSON.parse(model.toString("utf8", 20, 20 + model.readUInt32LE(12))) as {
        nodes: { name?: string }[];
        materials: { name?: string }[];
      };
      const wheels = json.nodes.filter(({ name }) => /^wheel_(fl|fr|rl|rr)$/i.test(name ?? ""));
      expect(wheels, id).toHaveLength(vehicle.type === "bike" ? 2 : 4);
      expect(wheels.some(({ name }) => /^wheel_f/i.test(name ?? "")), id).toBe(true);
      expect(wheels.some(({ name }) => /^wheel_r/i.test(name ?? "")), id).toBe(true);
      for (const kind of ["head", "tail"] as const) {
        const authored = json.materials.some(({ name }) => name?.toLowerCase().startsWith(kind));
        const patches = fitted[id]?.[kind] ?? [];
        for (const patch of patches) {
          expect(patch.length, id).toBe(75);
          expect(patch.every(Number.isFinite), id).toBe(true);
        }
        const hasLamp = kind === "tail" || vehicle.ui.silhouette !== "formula";
        expect(authored || patches.length > 0, `${id} ${kind}`).toBe(hasLamp);
      }
    }
  });

  it("the Draco decoder the loader asks for is served", () => {
    for (const f of ["draco_decoder.js", "draco_decoder.wasm", "draco_wasm_wrapper.js"]) expect(existsSync(join(root, "public/draco", f)), f).toBe(true);
  });
});
