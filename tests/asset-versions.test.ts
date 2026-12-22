import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { versioned } from "../lib/assets/versioned";
import versions from "../lib/assets/versions.json";
import { assetVersions } from "../scripts/asset-versions.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

describe("versions.json", () => {
  it("matches the files in public/vehicles", () => {
    const text = readFileSync(path.join(ROOT, "lib", "assets", "versions.json"), "utf8");
    expect(text, "vehicle files changed: run `node scripts/asset-versions.mjs` and keep the new lib/assets/versions.json").toBe(
      `${JSON.stringify(assetVersions(ROOT), null, 2)}\n`,
    );
  }, 60_000);
});

describe("versioned", () => {
  const supra = versions.supra_mk4;

  it("adds the version of each kind of file", () => {
    for (const v of [supra.model, supra.card, supra.sounds]) expect(v).toMatch(/^[0-9a-f]{10}$/);
    expect(versioned("/vehicles/supra_mk4/model.glb")).toBe(`/vehicles/supra_mk4/model.glb?v=${supra.model}`);
    expect(versioned("/vehicles/supra_mk4/card.webp")).toBe(`/vehicles/supra_mk4/card.webp?v=${supra.card}`);
    expect(versioned("/vehicles/supra_mk4/sounds/x.ogg")).toBe(`/vehicles/supra_mk4/sounds/x.ogg?v=${supra.sounds}`);
    expect(versioned("/vehicles/supra_mk4/sounds/gen/x.ogg")).toBe(`/vehicles/supra_mk4/sounds/gen/x.ogg?v=${supra.sounds}`);
  });

  it.each([
    ["an unknown id", "/vehicles/no_such_car/model.glb"],
    ["an id that is also an object property", "/vehicles/constructor/model.glb"],
    ["an address with a query", "/vehicles/supra_mk4/model.glb?v=1"],
    ["a sound with a query", "/vehicles/supra_mk4/sounds/gen/x.ogg?v=1"],
    ["another vehicle file", "/vehicles/supra_mk4/config.json"],
    ["a non-vehicle address", "/draco/draco_decoder.wasm"],
    ["a full address", "https://example.com/vehicles/supra_mk4/model.glb"],
  ])("leaves %s unchanged", (_, url) => {
    expect(versioned(url)).toBe(url);
  });
});

describe("assetVersions", () => {
  let root = "";
  const put = (file: string, bytes: number[]) => {
    const full = path.join(root, "public", "vehicles", file);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, Uint8Array.from(bytes));
  };

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "asset-versions-"));
    for (const id of ["car_b", "car_a"]) {
      put(`${id}/model.glb`, [1, 2, 3]);
      put(`${id}/card.webp`, [4, 5, 6]);
      put(`${id}/sounds/start.ogg`, [7, 8, 9]);
      put(`${id}/sounds/gen/idle.ogg`, [10, 11, 12]);
    }
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("changes only that car's sounds when one byte of one sound changes", () => {
    const before = assetVersions(root);
    put("car_a/sounds/gen/idle.ogg", [10, 11, 13]);
    const after = assetVersions(root);
    expect(after.car_a.sounds).not.toBe(before.car_a.sounds);
    expect(after).toEqual({ ...before, car_a: { ...before.car_a, sounds: after.car_a.sounds } });
  });

  it("changes the sounds version when a sound is renamed", () => {
    const before = assetVersions(root);
    rmSync(path.join(root, "public", "vehicles", "car_a", "sounds", "start.ogg"));
    put("car_a/sounds/stop.ogg", [7, 8, 9]);
    expect(assetVersions(root).car_a.sounds).not.toBe(before.car_a.sounds);
  });

  it("sorts the cars and leaves out what is missing", () => {
    put("car_0/card.webp", [1]);
    const found = assetVersions(root);
    expect(Object.keys(found)).toEqual(["car_0", "car_a", "car_b"]);
    expect(Object.keys(found.car_0)).toEqual(["card"]);
  });
});
