import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { World, type TileData } from "../components/cruise/world";
import { Landscape } from "../lib/cruise/terrain";
import { tileJob, tileJobCurrent, tileJobKey, tileTransferables } from "../lib/cruise/tileJob";

function worldFor(land: Landscape) {
  const gradient = { addColorStop() {} };
  const context = new Proxy({}, { get: (_, key) => key === "createLinearGradient" || key === "createRadialGradient" ? () => gradient : () => {} });
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) });
  vi.spyOn(THREE.TextureLoader.prototype, "load").mockImplementation(() => new THREE.Texture());
  return new World(land, 1);
}

type Built = { buildTile(ix: number, iz: number): void; tiles: Map<string, { mesh: THREE.Mesh }> };

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("tile job contract", () => {
  it("identifies and expires jobs", () => {
    const job = tileJob(21, 100, 3, -2);
    expect(tileJobKey(job)).toBe(tileJobKey({ ...job }));
    expect(tileJobKey(job)).not.toBe(tileJobKey({ ...job, roadSamples: 101 }));
    expect(tileJobCurrent(job, 21, 100)).toBe(true);
    expect(tileJobCurrent(job, 22, 100)).toBe(false);
    expect(tileJobCurrent(job, 21, 99)).toBe(false);
    expect(tileJobCurrent({ ...job, terrainVersion: 0 }, 21, 100)).toBe(false);
  });

  it("builds identical ground from a tile moved through a transfer", () => {
    const land = new Landscape(21);
    land.road.ensure(2000);
    const p = land.road.at(1500);
    const ix = Math.floor(p.x / 160), iz = Math.floor(p.z / 160), key = `${ix},${iz}`;
    const first = worldFor(land);
    (first as unknown as Built).buildTile(ix, iz);
    const data = first.takeFresh()[0].data;
    const geometry = (w: World) => (w as unknown as Built).tiles.get(key)!.mesh.geometry;
    const pos = Float32Array.from(geometry(first).getAttribute("position").array);
    const col = Float32Array.from(geometry(first).getAttribute("color").array);
    const sent = structuredClone(data, { transfer: tileTransferables(data) }) as TileData;
    expect(data.hs.byteLength).toBe(0);
    const second = worldFor(land);
    second.prime(new Map([[key, sent]]));
    (second as unknown as Built).buildTile(ix, iz);
    expect(Array.from(geometry(second).getAttribute("position").array)).toEqual(Array.from(pos));
    expect(Array.from(geometry(second).getAttribute("color").array)).toEqual(Array.from(col));
    first.dispose();
    second.dispose();
  }, 60_000);
});
