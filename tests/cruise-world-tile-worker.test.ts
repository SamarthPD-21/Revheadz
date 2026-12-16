import * as THREE from "three";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RANGES, World } from "../components/cruise/world";
import { Landscape } from "../lib/cruise/terrain";
import { TileBuilder, type TileRequest } from "../lib/cruise/tileWorker";

type Tiles = Map<string, { mesh: THREE.Mesh; plants: Record<string, number[]> }>;

/** Answers on `flush`, like a real worker answering between frames. */
class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  terminated = false;
  sent = 0;
  private inbox: TileRequest[] = [];
  private builder = new TileBuilder();
  postMessage(r: TileRequest) { this.inbox.push(r); this.sent++; }
  flush() { for (const r of this.inbox.splice(0)) this.onmessage?.({ data: this.builder.build(r) ?? { id: r.id, stale: true } }); }
  terminate() { this.terminated = true; }
}

beforeEach(() => {
  const gradient = { addColorStop() {} };
  const context = new Proxy({}, { get: (_, key) => key === "createLinearGradient" || key === "createRadialGradient" ? () => gradient : () => {} });
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) });
  vi.spyOn(THREE.TextureLoader.prototype, "load").mockImplementation(() => new THREE.Texture());
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const makeWorld = (worker?: FakeWorker) => {
  const world = new World(new Landscape(21), 1);
  world.setRange(RANGES.near);
  if (worker) world.useTileWorker(worker as unknown as Worker);
  return world;
};
const tilesOf = (w: World) => (w as unknown as { tiles: Tiles }).tiles;
const route = [1500, 1650, 1800].map((s) => { const land = new Landscape(21); land.road.ensure(2500); return { s, p: land.road.at(s) }; });

it("builds the same tiles from worker ground as on the main thread, with no holes near the car", () => {
  const main = makeWorld();
  const worker = new FakeWorker();
  const offloaded = makeWorld(worker);
  for (const { s, p } of route) {
    main.update(p.x, p.z, s, Infinity, false);
    for (let left = 1, guard = 0; left > 0; guard++) {
      expect(guard).toBeLessThan(200);
      left = offloaded.update(p.x, p.z, s, Infinity, false);
      const tx = Math.floor(p.x / 160), tz = Math.floor(p.z / 160);
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) expect(tilesOf(offloaded).has(`${tx + dx},${tz + dz}`)).toBe(true);
      worker.flush();
    }
  }
  expect(worker.sent).toBeGreaterThan(0);
  const a = tilesOf(main), b = tilesOf(offloaded);
  expect([...b.keys()].sort()).toEqual([...a.keys()].sort());
  for (const [key, tile] of a) {
    const other = b.get(key)!;
    for (const name of ["position", "color", "normal", "verge"]) {
      expect(Array.from(other.mesh.geometry.getAttribute(name).array as Float32Array)).toEqual(Array.from(tile.mesh.geometry.getAttribute(name).array as Float32Array));
    }
    expect(other.plants).toEqual(tile.plants);
  }
  main.dispose();
  offloaded.dispose();
  expect(worker.terminated).toBe(true);
}, 60_000);

it("falls back to building every tile on the main thread when the worker fails", () => {
  const worker = new FakeWorker();
  const world = makeWorld(worker);
  const main = makeWorld();
  const { s, p } = route[0];
  const expected = main.update(p.x, p.z, s, Infinity, false);
  expect(world.update(p.x, p.z, s, Infinity, false)).toBeGreaterThan(expected);
  worker.onerror?.(new Event("error"));
  expect(worker.terminated).toBe(true);
  expect(world.update(p.x, p.z, s, Infinity, false)).toBe(expected);
  expect([...tilesOf(world).keys()].sort()).toEqual([...tilesOf(main).keys()].sort());
  world.dispose();
  main.dispose();
}, 60_000);

it("publishes at most one tile beyond the car's ring per budgeted frame, never holding back the ground underfoot", () => {
  const all = makeWorld();
  const spread = makeWorld();
  const { s, p } = route[0];
  all.update(p.x, p.z, s, Infinity, false);
  const tx = Math.floor(p.x / 160), tz = Math.floor(p.z / 160);
  let before = 0;
  for (let left = 1, guard = 0; left > 0; guard++) {
    expect(guard).toBeLessThan(200);
    left = spread.update(p.x, p.z, s, 1e9, false);
    const tiles = tilesOf(spread);
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) expect(tiles.has(`${tx + dx},${tz + dz}`)).toBe(true);
    const far = [...tiles.keys()].filter((k) => { const [x, z] = k.split(",").map(Number); return Math.hypot(x - tx, z - tz) > 1.5; }).length;
    expect(far - before).toBeLessThanOrEqual(1);
    before = far;
  }
  expect([...tilesOf(spread).keys()].sort()).toEqual([...tilesOf(all).keys()].sort());
  all.dispose();
  spread.dispose();
}, 60_000);
