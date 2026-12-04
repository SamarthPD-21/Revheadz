import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MODELS } from "../lib/cruise/models";
import { vehicles } from "../lib/vehicles";
import { cardOf } from "../lib/vehicles/garage";

const root = join(__dirname, "..");
const MAX_MODEL_BYTES = 2_621_440;

describe("vehicle models and garage renders", () => {
  it("every vehicle has a registered model and a garage render", () => {
    for (const v of vehicles) {
      expect(MODELS[v.id], v.id).toBeDefined();
      const card = cardOf(v);
      expect(card, v.id).toBe(`/vehicles/${v.id}/card.webp`);
      expect(existsSync(join(root, "public", card!)), v.id).toBe(true);
    }
  });

  it("every registered model is a GLB within the size limit", () => {
    for (const [id, m] of Object.entries(MODELS)) {
      const file = join(root, "public/vehicles", id, m.file);
      expect(existsSync(file), file).toBe(true);
      // a binary glTF, at most 2.5 MB (they're Draco-compressed, with WebP textures)
      const model = readFileSync(file);
      const head = model.subarray(0, 4).toString("latin1");
      expect(head, file).toBe("glTF");
      expect(model.length, file).toBeLessThanOrEqual(MAX_MODEL_BYTES);
    }
  });

  it("the Draco decoder the loader asks for is served", () => {
    for (const f of ["draco_decoder.js", "draco_decoder.wasm", "draco_wasm_wrapper.js"]) expect(existsSync(join(root, "public/draco", f)), f).toBe(true);
  });
});
