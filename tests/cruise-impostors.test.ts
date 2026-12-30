import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { Texture, TextureLoader } from "three";
import { IMPOSTOR_SIZE, impostorMaterial, sceneryLod } from "../components/cruise/impostors";

describe("scenery distances", () => {
  beforeAll(() => {
    vi.stubGlobal("document", { createElement: () => ({}) });
    vi.spyOn(TextureLoader.prototype, "load").mockImplementation(() => new Texture());
  });

  afterAll(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps the close ring solid and overlaps the two representations over twelve metres", () => {
    for (const detailed of [false, true]) {
      const [start, end] = sceneryLod(detailed);
      expect(start).toBeGreaterThanOrEqual(60);
      expect(end - start).toBe(12);
      expect(end).toBe(detailed ? 95 : 75);
    }
  });

  it("fits tree, bush and rock cards inside their roadside clearance footprints", () => {
    expect(Object.keys(IMPOSTOR_SIZE)).toEqual(["pine", "broad", "bush", "rock"]);
    expect(IMPOSTOR_SIZE.pine[0] / 2).toBeLessThan(4);
    expect(IMPOSTOR_SIZE.broad[0] / 2).toBeLessThan(4.5);
    expect(IMPOSTOR_SIZE.bush[0] / 2).toBeLessThanOrEqual(2);
    expect(IMPOSTOR_SIZE.rock[0] / 2).toBeLessThanOrEqual(1.8);
  });

  it("uses alpha-to-coverage for foliage impostor materials", () => {
    const pine = impostorMaterial("pine");
    const rock = impostorMaterial("rock");
    expect(pine.alphaToCoverage).toBe(true);
    expect(rock.alphaToCoverage).toBe(true);
    expect(pine.alphaTest).toBeGreaterThan(0);
  });
});
