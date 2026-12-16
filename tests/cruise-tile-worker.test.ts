import * as THREE from "three";
import { afterEach, expect, it, vi } from "vitest";
import { World } from "../components/cruise/world";
import { Landscape } from "../lib/cruise/terrain";
import { tileJob } from "../lib/cruise/tileJob";
import { TileBuilder, tileResponseTransferables } from "../lib/cruise/tileWorker";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("builds the same ground in a worker-style builder as the world does, moving its buffers", () => {
  const land = new Landscape(21);
  land.road.ensure(2000);
  const p = land.road.at(1500);
  const ix = Math.floor(p.x / 160), iz = Math.floor(p.z / 160);
  const gradient = { addColorStop() {} };
  const context = new Proxy({}, { get: (_, key) => key === "createLinearGradient" || key === "createRadialGradient" ? () => gradient : () => {} });
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) });
  vi.spyOn(THREE.TextureLoader.prototype, "load").mockImplementation(() => new THREE.Texture());
  const world = new World(land, 1);
  (world as unknown as { buildTile(ix: number, iz: number): void }).buildTile(ix, iz);
  const data = world.takeFresh()[0].data;
  const expectedHs = Array.from(data.hs), expectedCols = Array.from(data.cols);

  const request = { id: 7, job: tileJob(21, land.road.samples, ix, iz) };
  const out = new TileBuilder().build(request)!;
  expect(out.id).toBe(7);
  expect(Array.from(out.hs)).toEqual(expectedHs);
  expect(Array.from(out.cols)).toEqual(expectedCols);

  const moved = structuredClone(out, { transfer: tileResponseTransferables(out) });
  expect(out.hs.byteLength).toBe(0);
  expect(Array.from(moved.hs)).toEqual(expectedHs);
  expect(new TileBuilder().build({ id: 8, job: { ...request.job, roadVersion: 0 } })).toBeNull();
  world.dispose();
}, 60_000);
