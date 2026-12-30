import * as THREE from "three";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RANGES, WORKER_STALL_MS, World } from "../components/cruise/world";
import { Landscape } from "../lib/cruise/terrain";
import { TileBuilder, type WorkerRequest } from "../lib/cruise/tileWorker";

type Tiles = Map<string, { mesh: THREE.Mesh; plants: Record<string, number[]> }>;

/** Answers on `flush`, like a real worker answering between frames. */
class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  terminated = false;
  sent = 0;
  farSent = 0;
  private inbox: WorkerRequest[] = [];
  private builder = new TileBuilder();
  postMessage(r: WorkerRequest) { this.inbox.push(r); if ("far" in r) this.farSent++; else this.sent++; }
  flush() { for (const r of this.inbox.splice(0)) { const [out, transfer] = this.builder.handle(r); this.onmessage?.({ data: structuredClone(out, { transfer }) }); } }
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
    for (const name of ["position", "color", "normal", "verge", "bakedLight"]) {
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

it("takes the tiles back from a worker that stops answering or sends an unreadable reply", () => {
  const main = makeWorld();
  const { s, p } = route[0];
  const expected = main.update(p.x, p.z, s, Infinity, false);
  let clock = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => clock);

  const silent = new FakeWorker();
  const stalled = makeWorld(silent);
  expect(stalled.update(p.x, p.z, s, Infinity, false)).toBeGreaterThan(expected);
  clock += WORKER_STALL_MS - 1;
  expect(stalled.update(p.x, p.z, s, Infinity, false)).toBeGreaterThan(expected);
  expect(silent.terminated).toBe(false);
  clock += 2;
  expect(stalled.update(p.x, p.z, s, Infinity, false)).toBeLessThanOrEqual(expected);
  expect(silent.terminated).toBe(true);
  expect([...tilesOf(stalled).keys()].sort()).toEqual([...tilesOf(main).keys()].sort());

  const garbled = new FakeWorker();
  const broken = makeWorld(garbled);
  broken.update(p.x, p.z, s, Infinity, false);
  (garbled as unknown as { onmessageerror: () => void }).onmessageerror();
  expect(garbled.terminated).toBe(true);
  expect(broken.update(p.x, p.z, s, Infinity, false)).toBeLessThanOrEqual(expected);
  expect([...tilesOf(broken).keys()].sort()).toEqual([...tilesOf(main).keys()].sort());
  for (const w of [main, stalled, broken]) w.dispose();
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

it("lays the same far ground and horizon from worker-sampled lattice points, dropping ones the road has since outgrown", () => {
  const main = makeWorld();
  const worker = new FakeWorker();
  const offloaded = makeWorld(worker);
  const farOf = (w: World) => (w as unknown as { far: THREE.Mesh }).far;
  for (const { s, p } of route) {
    for (let left = 1, guard = 0; left > 0; guard++) {
      expect(guard).toBeLessThan(2000);
      left = main.update(p.x, p.z, s, Infinity, false);
    }
    for (let left = 1, guard = 0; left > 0; guard++) {
      expect(guard).toBeLessThan(200);
      left = offloaded.update(p.x, p.z, s, Infinity, false);
      worker.flush();
    }
    const a = farOf(main), b = farOf(offloaded);
    expect(b.position.toArray()).toEqual(a.position.toArray());
    for (const name of ["position", "color", "normal"]) {
      expect(Array.from(b.geometry.getAttribute(name).array as Float32Array)).toEqual(Array.from(a.geometry.getAttribute(name).array as Float32Array));
    }
  }
  expect(worker.farSent).toBeGreaterThan(0);

  // An answer for points asked before the road grew is thrown away, never laid.
  const late = makeWorld(worker);
  const { s, p } = route[0];
  const asked = worker.farSent;
  for (let guard = 0; worker.farSent === asked; guard++) {
    expect(guard).toBeLessThan(200);
    late.update(p.x, p.z, s, Infinity, false);
    if (worker.farSent === asked) worker.flush();
  }
  const lateRoad = (late as unknown as { land: Landscape }).land.road;
  lateRoad.ensure(lateRoad.length + 1000);
  worker.flush();
  expect((late as unknown as { farSlot: Map<number, number> }).farSlot.size).toBe(0);
  main.dispose();
  offloaded.dispose();
  late.dispose();
}, 60_000);

type Internals = { tileWork: unknown; tilePool: { active: number }; tiles: Tiles; chunks: Map<unknown, THREE.Group> };
const inside = (w: World) => w as unknown as Internals;

it("hands back the mesh of a half-built tile when the graphics tier changes", () => {
  const world = makeWorld();
  const { s, p } = route[0];
  world.update(p.x, p.z, s, Infinity, false);
  for (const tier of ["high", "low", "ultra", "medium", "high", "low"] as const) {
    // no time budget: one slice of the next stale tile, then stop
    world.setRange(RANGES.near, tier === "low" ? "ultra" : "low");
    world.update(p.x, p.z, s, 0, false);
    expect(inside(world).tileWork).not.toBeNull();
    world.setRange(RANGES.near, tier);
    expect(inside(world).tileWork).toBeNull();
    expect(inside(world).tilePool.active).toBe(inside(world).tiles.size);
  }
  expect(() => world.update(p.x, p.z, s, Infinity, false)).not.toThrow();
  world.dispose();
}, 60_000);

it("marks the ground only under the plants drawn, laying the marks again when density changes", () => {
  const { s, p } = route[0];
  const built = (density: number) => {
    const world = new World(new Landscape(21), 1);
    world.setRange({ ...RANGES.near, density });
    world.update(p.x, p.z, s, Infinity, false);
    return world;
  };
  const marks = (w: World) => [...inside(w).tiles].sort(([a], [b]) => a.localeCompare(b))
    .map(([, t]) => { const a = t.mesh.geometry.getAttribute("bakedLight"); return Array.from({ length: a.count }, (_, i) => a.getZ(i)); });
  const total = (w: World) => marks(w).flat().reduce((sum, v) => sum + v, 0);
  const changed = built(1), fresh = built(0.45);
  const full = total(changed);
  changed.setRange({ ...RANGES.near, density: 0.45 });
  expect(marks(changed)).toEqual(marks(fresh));
  expect(total(changed)).toBeLessThan(full);
  // with no plants drawn, only the roadside props leave marks
  for (const group of inside(changed).chunks.values()) delete group.userData.contacts;
  changed.setRange({ ...RANGES.near, density: 0 });
  expect(total(changed)).toBe(0);
  changed.dispose();
  fresh.dispose();
}, 60_000);
