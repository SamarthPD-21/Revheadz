import * as THREE from "three";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { RANGES, World } from "../components/cruise/world";
import { Landscape } from "../lib/cruise/terrain";
import type { TileData } from "../lib/cruise/tileJob";
import { hash2 } from "../lib/cruise/noise";
import { SCENERY_CELL } from "../lib/cruise/streaming";
import { lin } from "../lib/cruise/tileSample";
import { CROWNS, crownFor, plantVariation, readyPlants, shadeBase } from "../lib/cruise/plantPrep";
import { treeGeometry } from "../components/cruise/trees";
import { IMPOSTOR_SIZE } from "../components/cruise/impostors";
import { PLANT_RADIUS } from "../components/cruise/world";

const TILE = 160;

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function stubCanvas() {
  const gradient = { addColorStop() {} };
  const context = new Proxy({}, { get: (_, key) => key === "createLinearGradient" || key === "createRadialGradient" ? () => gradient : () => {} });
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) });
  vi.spyOn(THREE.TextureLoader.prototype, "load").mockImplementation(() => new THREE.Texture());
}

function run<T>(g: Generator<void, T>): T {
  for (;;) { const r = g.next(); if (r.done) return r.value; }
}

describe("plant preparation", () => {
  it("matches the matrices, colours and ranks a world builds, bit for bit", () => {
    const land = new Landscape(21);
    land.road.ensure(2000);
    const p = land.road.at(1500);
    const ix = Math.floor(p.x / TILE), iz = Math.floor(p.z / TILE);
    stubCanvas();
    const world = new World(land, 1);
    (world as unknown as { buildTile(ix: number, iz: number): void }).buildTile(ix, iz);
    type Band = { x: number; z: number; mats: Float32Array; cols: Float32Array; fraction: number };
    const tile = (world as unknown as { tiles: Map<string, { plants: Record<string, number[]>; ready: Record<string, Band[]> }> }).tiles.values().next().value!;

    let planted = 0;
    for (const kind of ["pine", "broad", "bush", "rock", "grass", "flower"]) {
      const seed = land.seed + ["pine", "broad", "bush", "rock", "grass", "flower"].indexOf(kind);
      const list = tile.plants[kind];
      planted += list.length;
      // the grouping as it stood inside the world, kept here as the reference
      const cells = new Map<string, number[]>();
      for (let i = 0; i < list.length; i += 8) {
        const key = `${Math.floor(Math.fround(list[i]) / SCENERY_CELL)},${Math.floor(Math.fround(list[i + 2]) / SCENERY_CELL)}`;
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key)!.push(i);
      }
      const ref: Band[] = [];
      for (const [key, cell] of cells) {
        const [x, z] = key.split(",").map(Number);
        const mats = new Float32Array(cell.length * 16), cols = new Float32Array(cell.length * 3);
        cell.forEach((k, i) => {
          const crown = crownFor(kind);
          const v = crown ? plantVariation(list[k], list[k + 2], seed, crown) : { width: 1, height: 1, leanX: 0, leanZ: 0, red: 1, green: 1, blue: 1 };
          const s = list[k + 4];
          const m = new THREE.Matrix4().compose(
            new THREE.Vector3(list[k], list[k + 1], list[k + 2]),
            new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), list[k + 3]),
            new THREE.Vector3(s * v.width, s * v.height, s * v.width),
          );
          m.elements[4] = v.leanX * m.elements[5];
          m.elements[6] = v.leanZ * m.elements[5];
          m.toArray(mats, i * 16);
          cols.set([lin(list[k + 5]) * v.red, lin(list[k + 6]) * v.green, lin(list[k + 7]) * v.blue], i * 3);
        });
        ref.push({ x: (x + 0.5) * SCENERY_CELL, z: (z + 0.5) * SCENERY_CELL, mats, cols, fraction: hash2(x, z, seed) / 4294967296 });
      }
      const got = run(readyPlants(list, seed, crownFor(kind)));
      const flat = (bands: Band[]) => bands.map((b) => [b.x, b.z, b.fraction, ...b.mats, ...b.cols]);
      expect(flat(got)).toEqual(flat(ref));
      expect(flat(tile.ready[kind])).toEqual(flat(ref));
    }
    expect(planted).toBeGreaterThan(0);
    world.dispose();
  }, 60_000);
});

describe("plants reloaded from the tile cache", () => {
  type Tiles = Map<string, { plants: Record<string, number[]>; ready: Record<string, { mats: Float32Array; cols: Float32Array }[]> }>;
  const tilesOf = (w: World) => (w as unknown as { tiles: Tiles }).tiles;
  const drawn = (w: World) => w.group.children.flatMap((m) => {
    if (!(m instanceof THREE.InstancedMesh) || !m.name) return [];
    const at: string[] = [];
    const e = m.instanceMatrix.array;
    for (let i = 0; i < m.count * 16; i += 16) at.push(`${m.name} ${e[i + 12]} ${e[i + 13]} ${e[i + 14]}`);
    return at;
  }).sort();

  const cache = new Map<string, TileData>();
  let laid = 0;
  let stops: { s: number; p: { x: number; z: number } }[] = [];

  beforeAll(() => {
    stubCanvas();
    const route = new Landscape(21);
    route.road.ensure(2500);
    stops = [1500, 1900, 1500].map((s) => ({ s, p: route.road.at(s) }));
    const first = new World(new Landscape(21), 1);
    first.setRange(RANGES.extreme);
    for (const { s, p } of stops) first.warmUp(p.x, p.z, s);
    // keep each tile's first build: one rebuilt on the way back saw more road than a new world has laid, and is refused
    for (const { key, data } of first.takeFresh()) if (!cache.has(key)) cache.set(key, structuredClone(data));
    laid = (first as unknown as { land: Landscape }).land.road.length;
    first.dispose();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }, 60_000);

  it.each(["near", "medium", "far", "extreme"] as const)("stand where freshly built ones do on the %s preset, driving on and back", (preset) => {
    stubCanvas();
    // a tile saved with more road than a new world has laid is refused, so lay as much as the first visit did
    const revisit = () => {
      const land = new Landscape(21);
      land.road.ensure(laid);
      const world = new World(land, 1);
      world.setRange(RANGES[preset]);
      return world;
    };
    const fresh = revisit();
    const reloaded = revisit();
    reloaded.prime(structuredClone(cache));
    for (const [n, { s, p }] of stops.entries()) {
      fresh.warmUp(p.x, p.z, s);
      reloaded.warmUp(p.x, p.z, s);
      // every tile of the first load comes from the cache, so none is handed back to be saved
      if (!n) expect(reloaded.takeFresh()).toEqual([]);
      const a = tilesOf(fresh), b = tilesOf(reloaded);
      expect([...b.keys()].sort()).toEqual([...a.keys()].sort());
      for (const [key, tile] of a) {
        const other = b.get(key)!;
        for (const kind of Object.keys(tile.plants)) {
          const want = tile.plants[kind], got = other.plants[kind];
          expect(got.length, `${key} ${kind}`).toBe(want.length);
          // the cache holds float32, so that is the precision a position can come back with
          const places = (list: number[]) => list.filter((_, i) => i % 8 < 3).map(Math.fround);
          expect(places(got)).toEqual(places(want));
          const looks = (bands: typeof tile.ready[string]) => bands.flatMap((band) => [...band.mats, ...band.cols]);
          const wantLooks = looks(tile.ready[kind]), gotLooks = looks(other.ready[kind]);
          expect(gotLooks.length).toBe(wantLooks.length);
          expect(gotLooks.every((v, i) => Math.abs(v - wantLooks[i]) < 1e-4), `${key} ${kind} variation`).toBe(true);
        }
      }
      expect(drawn(reloaded)).toEqual(drawn(fresh));
    }
    fresh.dispose();
    reloaded.dispose();
  }, 120_000); // two worlds at full range: over a minute when the rest of the suite shares the machine
});

describe("base shading", () => {
  it("darkens a trunk's foot and leaves the foliage to its own shader", () => {
    const g = shadeBase(treeGeometry("bush"));
    const color = g.getAttribute("color"), leaf = g.getAttribute("foliage");
    let darkestWood = 1;
    for (let i = 0; i < leaf.count; i++) {
      if (leaf.getX(i)) expect(color.getX(i)).toBe(1);
      else darkestWood = Math.min(darkestWood, color.getX(i));
    }
    expect(darkestWood).toBeLessThan(0.85);
    g.dispose();
  });
});

describe("plant variation", () => {
  it("keeps a plant on a cell edge in the same cell once its position has been cached as float32", () => {
    // just short of the edge in full precision, on it once rounded
    const edge = [SCENERY_CELL * 40 - 1e-9, 3, 5, 0, 1, 1, 1, 1];
    const cellsOf = (plants: number[]) => run(readyPlants(plants, 77)).map((b) => [b.x, b.z]);
    expect(cellsOf(edge)).toEqual(cellsOf(Array.from(new Float32Array(edge))));
  });

  const list: number[] = [];
  for (let i = 0; i < 400; i++) list.push(i * 3.137 - 500.3, 12.4, i * 1.913 + 40.7, i % 6, 0.8 + (i % 9) * 0.2, 1, 0.9, 0.8);
  const bandsFor = (plants: number[], seed = 77) => run(readyPlants(plants, seed, CROWNS.broad));

  it("keeps every position, count and ground contact while varying colour and crown", () => {
    const plain = run(readyPlants(list, 77));
    const varied = bandsFor(list);
    expect(varied.map((b) => [b.x, b.z, b.fraction, b.cols.length])).toEqual(plain.map((b) => [b.x, b.z, b.fraction, b.cols.length]));
    for (const [n, band] of varied.entries()) {
      for (let i = 0; i < band.mats.length; i += 16) {
        expect(Array.from(band.mats.subarray(i + 12, i + 15))).toEqual(Array.from(plain[n].mats.subarray(i + 12, i + 15)));
        expect([band.mats[i + 1], band.mats[i + 9]]).toEqual([0, 0]);
      }
    }
  });

  it("draws width, height, lean and hue from separate hashes", () => {
    const samples = Array.from({ length: 2000 }, (_, i) => plantVariation(i * 7.31, i * -3.77, 5, CROWNS.pine));
    const keys = ["width", "height", "leanX", "leanZ", "red"] as const;
    const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length;
    for (let a = 0; a < keys.length; a++) {
      for (let b = a + 1; b < keys.length; b++) {
        const x = samples.map((s) => s[keys[a]]), y = samples.map((s) => s[keys[b]]);
        const mx = mean(x), my = mean(y);
        const cov = mean(x.map((v, i) => (v - mx) * (y[i] - my)));
        const r = cov / Math.sqrt(mean(x.map((v) => (v - mx) ** 2)) * mean(y.map((v) => (v - my) ** 2)));
        expect(Math.abs(r), `${keys[a]} ${keys[b]}`).toBeLessThan(0.1);
      }
    }
    expect(plantVariation(10, 20, 5, CROWNS.pine)).not.toEqual(plantVariation(10, 20, 6, CROWNS.pine));
  });

  it("keeps the widest, tallest, most leaning tree and card inside its clearance radius in full wind", () => {
    for (const kind of ["pine", "broad", "bush"] as const) {
      const { width: [, width], height: [, height], lean } = CROWNS[kind];
      const wind = (y: number) => Math.max(0, y - 0.8) * 0.035 * 2.6 * Math.hypot(1.3, 0.7);
      const reach = (r: number, y: number) => (r + wind(y)) * width + Math.abs(y) * height * lean;
      const geometry = treeGeometry(kind);
      const decode = geometry.userData.meshDecode as { offset: [number, number, number]; scale: [number, number, number] } | undefined;
      const read = (attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, i: number, c: number) => {
        const raw = attr.getComponent(i, c);
        return decode ? decode.offset[c] + raw * decode.scale[c] : raw;
      };
      for (const name of ["position", "positionOther"]) {
        const p = geometry.getAttribute(name) as THREE.BufferAttribute;
        for (let i = 0; i < p.count; i++) expect(reach(Math.hypot(read(p, i, 0), read(p, i, 2)), read(p, i, 1))).toBeLessThanOrEqual(PLANT_RADIUS[kind]);
      }
      const [w, h, bottom] = IMPOSTOR_SIZE[kind];
      expect(reach(w / 2, bottom + h)).toBeLessThanOrEqual(PLANT_RADIUS[kind]);
      geometry.dispose();
    }
    expect(["rock", "grass", "flower"].map(crownFor)).toEqual([undefined, undefined, undefined]);
  });
});
