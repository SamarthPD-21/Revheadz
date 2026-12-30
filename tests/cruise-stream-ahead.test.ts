import * as THREE from "three";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RANGES, World } from "../components/cruise/world";
import { aheadCost, streamBudget, StreamMotion } from "../lib/cruise/streaming";
import { Landscape } from "../lib/cruise/terrain";
import { TileBuilder, type WorkerRequest } from "../lib/cruise/tileWorker";
import { tileJob } from "../lib/cruise/tileJob";

let clock = 1000;
beforeEach(() => {
  clock = 1000;
  const gradient = { addColorStop() {} };
  const context = new Proxy({}, { get: (_, key) => key === "createLinearGradient" || key === "createRadialGradient" ? () => gradient : () => {} });
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) });
  vi.spyOn(THREE.TextureLoader.prototype, "load").mockImplementation(() => new THREE.Texture());
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** Each look at the clock costs a fixed time, so a budget buys the same work on any machine. */
const tick = (ms: number) => vi.spyOn(performance, "now").mockImplementation(() => (clock += ms));

class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  private inbox: WorkerRequest[] = [];
  private builder = new TileBuilder();
  postMessage(r: WorkerRequest) { this.inbox.push(r); }
  flush() { for (const r of this.inbox.splice(0)) this.onmessage?.({ data: this.builder.handle(r)[0] }); }
  terminate() {}
}

const inside = (w: World) => w as unknown as { tiles: Map<string, unknown>; far: THREE.Mesh };

it("ranks ground underfoot first, then ahead before behind", () => {
  expect(aheadCost(-1, 0, 1, 0)).toBeLessThan(aheadCost(3, 0, 1, 0));
  expect(aheadCost(4, 0, 1, 0)).toBeLessThan(aheadCost(-3, 0, 1, 0));
  expect(aheadCost(3, 0, 0, 0)).toBe(aheadCost(-3, 0, 0, 0));
});

it("spends more only when fast and falling behind", () => {
  expect(streamBudget(2, 90, false)).toBe(2);
  expect(streamBudget(2, 10, true)).toBe(2);
  expect(streamBudget(2, 90, true)).toBe(4);
});

it("reads speed and heading from the camera's travel, ignoring jumps", () => {
  const m = new StreamMotion();
  for (let i = 0; i <= 120; i++) m.track(0, -i, i * (1000 / 60));
  expect(m.speed).toBeCloseTo(60, 0);
  expect(m.hz).toBeCloseTo(-1);
  m.track(5000, 0, 2020, Math.PI);
  expect(m.speed).toBe(0);
  expect(m.hx).toBeCloseTo(-1);
});

it("samples in the worker the wide halo the fine shading reads", () => {
  const land = new Landscape(21);
  land.road.ensure(2500);
  const out = new TileBuilder().build({ id: 1, job: tileJob(21, land.road.samples, 0, 0), pad: 12 })!;
  expect(out.halo!.length).toBe((41 + 24) ** 2);
  // its middle is the tile's own ground
  expect(out.halo![12 * 65 + 12]).toBe(out.hs[43 + 1]);
});

it("builds the tiles ahead of the camera before those behind it", () => {
  const world = new World(new Landscape(21), 1);
  world.setRange(RANGES.near);
  const land = new Landscape(21);
  land.road.ensure(2500);
  const p = land.road.at(1500);
  const tx = Math.floor(p.x / 160), tz = Math.floor(p.z / 160);
  const hx = Math.cos(0.3), hz = Math.sin(0.3);
  world.setCamera(p.x, p.y + 3, p.z, 0.3);
  tick(0.05);
  const along: number[] = [];
  const seen = new Set<string>();
  for (let left = 1, guard = 0; left > 0; guard++) {
    expect(guard).toBeLessThan(20000);
    left = world.update(p.x, p.z, 1500, 2, false);
    for (const key of inside(world).tiles.keys()) {
      if (seen.has(key)) continue;
      seen.add(key);
      const [x, z] = key.split(",").map(Number);
      if (Math.hypot(x - tx, z - tz) > 1.5) along.push((x - tx) * hx + (z - tz) * hz);
    }
  }
  const half = along.length >> 1;
  const mean = (a: number[]) => a.reduce((sum, v) => sum + v, 0) / a.length;
  expect(mean(along.slice(0, half))).toBeGreaterThan(mean(along.slice(half)) + 1);
  world.dispose();
}, 60_000);

it("keeps the near and far ground with the camera at top speed", () => {
  const world = new World(new Landscape(21), 1);
  world.setRange(RANGES.near);
  const worker = new FakeWorker();
  world.useTileWorker(worker as unknown as Worker);
  const land = new Landscape(21);
  land.road.ensure(9000);
  let s = 1500;
  let p = land.road.at(s);
  world.warmUp(p.x, p.z, s);
  tick(0.02);
  for (let frame = 0; frame < 1500; frame++) {
    clock += 1000 / 60;
    s += 100 / 60;
    p = land.road.at(s);
    world.update(p.x, p.z, s);
    worker.flush();
    const tx = Math.floor(p.x / 160), tz = Math.floor(p.z / 160);
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) expect(inside(world).tiles.has(`${tx + dx},${tz + dz}`)).toBe(true);
    const far = inside(world).far;
    const half = RANGES.near.far * 50;
    expect(Math.hypot(far.position.x + half - p.x, far.position.z + half - p.z)).toBeLessThan(700);
  }
  world.dispose();
}, 60_000);
