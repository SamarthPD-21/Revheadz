import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { World, RANGES, type Range } from "../components/cruise/world";
import {
  DECOR_RADIUS, FAMILY_TIER, decorTier, roadsideCandidates, roadsideSteps, weathering,
  type RoadsideFamily, type RoadsideProp, type RoadsideSite,
} from "../lib/cruise/roadsideProps";
import type { DecorBatch } from "../components/cruise/roadDetails";
import { rightOf, surfaceY, type RoadPoint } from "../lib/cruise/road";
import { Landscape } from "../lib/cruise/terrain";

const FAMILIES: RoadsideFamily[] = ["stones", "grates", "markers"];

const flat = (s: number): RoadPoint => ({ s, x: s, y: 40, z: -500, heading: 0, curvature: 0, grade: 0, bank: 0, halfWidth: 4.2 });
const site = (over: Partial<RoadsideSite> = {}): RoadsideSite => ({
  at: flat,
  bridge: () => false,
  barrier: () => false,
  clear: () => true,
  ground: (p, d) => surfaceY(p, d) - 0.2,
  terrain: () => 40,
  ...over,
});

function place(from: number, to: number, where = site(), seed = 42): RoadsideProp[] {
  const work = roadsideSteps(seed, from, to, where);
  let result = work.next();
  while (!result.done) result = work.next();
  return result.value;
}

describe("roadside candidates", () => {
  it("are the same whichever order the stretches are generated in", () => {
    const forward = [0, 1, 2, 3].map((c) => place(c * 100, c * 100 + 100));
    const backward = [3, 2, 1, 0].map((c) => place(c * 100, c * 100 + 100)).reverse();
    expect(backward).toEqual(forward);
    expect(forward.flat().length).toBeGreaterThan(0);
  });

  it("splits at absolute station boundaries with nothing lost or repeated, below zero too", () => {
    for (const family of FAMILIES) for (const side of [-1, 1] as const) {
      const whole = roadsideCandidates(7, -1000, 1000, family, side);
      const parts = [];
      for (let from = -1000; from < 1000; from += 100) parts.push(...roadsideCandidates(7, from, from + 100, family, side));
      expect(parts).toEqual(whole);
      expect(whole.some((c) => c.s < 0)).toBe(true);
      expect(new Set(whole.map((c) => c.s)).size).toBe(whole.length);
      const cut = whole[3].s;
      expect(roadsideCandidates(7, cut, cut + 1, family, side)).toEqual([whole[3]]);
      expect(roadsideCandidates(7, cut - 1, cut, family, side)).toEqual([]);
    }
  });

  it("differ by seed, side and family", () => {
    const key = (seed: number, family: RoadsideFamily, side: 1 | -1) => JSON.stringify(roadsideCandidates(seed, 0, 2000, family, side).map((c) => c.s));
    expect(key(1, "stones", 1)).not.toBe(key(2, "stones", 1));
    expect(key(1, "stones", 1)).not.toBe(key(1, "stones", -1));
    expect(key(1, "stones", 1)).not.toBe(key(1, "grates", 1));
  });

  it("tints existing fixtures repeatably within a narrow weathered range", () => {
    const tones = Array.from({ length: 200 }, (_, i) => weathering(3, i * 50, i % 2 ? 1 : -1));
    for (const tone of tones) { expect(tone).toBeGreaterThanOrEqual(0.7); expect(tone).toBeLessThanOrEqual(1); }
    expect(new Set(tones).size).toBeGreaterThan(100);
    expect(weathering(3, 150, 1)).toBe(weathering(3, 150, 1));
  });
});

describe("roadside placement", () => {
  const all = () => place(0, 6000);

  it("puts every family off the driving surface and on the ground", () => {
    const props = all();
    expect(new Set(props.map((p) => p.family))).toEqual(new Set(FAMILIES));
    for (const p of props) {
      const d = p.z + 500;
      expect(Math.abs(d)).toBeGreaterThan(4.2 + 1.8);
      expect(Math.abs(p.y - (40 - 0.2))).toBeLessThan(0.08);
    }
  });

  it("keeps out of barriers, bridges and their transitions, blocked ground, water and steep cuts", () => {
    expect(place(0, 2000, site({ barrier: () => true }))).toEqual([]);
    expect(place(0, 2000, site({ bridge: () => true }))).toEqual([]);
    expect(place(0, 2000, site({ clear: () => false }))).toEqual([]);
    expect(place(0, 2000, site({ ground: () => 0.2 }))).toEqual([]);
    expect(place(0, 2000, site({ terrain: () => 45 }))).toEqual([]);
    expect(place(0, 2000, site({ terrain: () => 30 }))).toEqual([]);
    const railed = place(0, 2000, site({ barrier: (_, side) => side === 1 }));
    expect(railed.length).toBeGreaterThan(0);
    expect(railed.every((p) => p.z < -500)).toBe(true);
    const deck = place(0, 3000, site({ bridge: (p) => p.s! >= 1000 && p.s! < 2000 }));
    expect(deck.some((p) => p.s < 1000)).toBe(true);
    expect(deck.some((p) => p.s >= 2000)).toBe(true);
    expect(deck.filter((p) => p.s > 993 && p.s < 2007)).toEqual([]);
  });

  it("leaves mandatory posts and sign locations free", () => {
    const wide = place(0, 24000, site({ at: (s) => ({ ...flat(s), halfWidth: 7.8 }) }));
    const near = (s: number, every: number) => Math.abs(s - Math.round(s / every) * every);
    for (const p of wide) {
      if (p.family === "grates" || p.family === "stones") expect(near(p.s, 50)).toBeGreaterThanOrEqual(2);
      if (p.family === "markers") expect(near(p.s, 50)).toBeGreaterThanOrEqual(10);
      if (p.s < 500) continue;
      expect(near(p.s, 1200)).toBeGreaterThanOrEqual(5);
      if (p.z > -500) expect(near(p.s, 1000)).toBeGreaterThanOrEqual(5);
    }
    const bends = place(0, 4000, site({ at: (s) => ({ ...flat(s), curvature: 1 / 90 }) }));
    expect(bends.length).toBeGreaterThan(0);
    expect(bends.filter((p) => p.family !== "grates" && p.z < -500)).toEqual([]);
  });

  it("follows bank, grade and the verge slope, and drains only the low side", () => {
    const banked = (s: number): RoadPoint => ({ ...flat(s), y: 40 + s * 0.05, grade: 0.05, bank: 0.04 });
    const props = place(0, 3000, site({ at: banked, ground: surfaceY, terrain: (x) => 40 + x * 0.05 }));
    for (const p of props) {
      if (p.family === "markers") continue;
      expect(p.roll).toBeCloseTo(Math.atan(0.04), 5);
      expect(p.pitch).toBeCloseTo(-Math.atan(0.05), 5);
    }
    const grates = props.filter((p) => p.family === "grates");
    expect(grates.length).toBeGreaterThan(0);
    expect(grates.every((p) => p.z > -500)).toBe(true);
  });

  it("never lets one family's prop clip another's, across chunk boundaries too", () => {
    // the furthest each shape reaches from its centre at its largest
    const reach: Record<RoadsideFamily, number> = { stones: 0.6, grates: 0.48, markers: 0.1 };
    const clashes: string[] = [];
    for (let seed = 1; seed <= 60; seed++) {
      const props: RoadsideProp[] = [];
      for (let c = 0; c < 60; c++) props.push(...place(c * 100, c * 100 + 100, site(), seed));
      for (let i = 0; i < props.length; i++) for (let j = i + 1; j < props.length && props[j].s - props[i].s < 3; j++) {
        const a = props[i], b = props[j];
        if (Math.hypot(a.x - b.x, a.z - b.z) >= reach[a.family] + reach[b.family]) continue;
        const chunk = Math.floor(a.s / 100) === Math.floor(b.s / 100) ? "" : " across chunks";
        clashes.push(`seed ${seed}: ${a.family} ${a.s.toFixed(2)} / ${b.family} ${b.s.toFixed(2)}${chunk}`);
      }
    }
    expect(clashes).toEqual([]);
  }, 60_000);

  it("keeps the lower tiers' props where they are when more families are drawn", () => {
    const tiered = (tier: number) => {
      const work = roadsideSteps(21, 0, 6000, site(), tier);
      let result = work.next();
      while (!result.done) result = work.next();
      return result.value;
    };
    const all = tiered(3);
    for (const tier of [1, 2]) expect(all.filter((p) => FAMILY_TIER[p.family] <= tier)).toEqual(tiered(tier));
  });

  it("can be abandoned part way and started again with the same result", () => {
    const work = roadsideSteps(42, 0, 1000, site());
    expect(work.next().done).toBe(false);
    expect(work.next().done).toBe(false);
    work.return([]);
    expect(work.next().done).toBe(true);
    expect(place(0, 1000)).toEqual(place(0, 1000));
  });
});

describe("decoration tiers", () => {
  it("follows the view distance: nothing on low, then one, two and three families", () => {
    expect([RANGES.near, RANGES.medium, RANGES.far, RANGES.extreme].map((r) => decorTier(r.ring))).toEqual([0, 1, 2, 3]);
    expect(DECOR_RADIUS).toEqual([0, 100, 180, 250]);
  });
});

type Built = {
  buildChunk(c: number): THREE.Group;
  buildChunkSteps(c: number): Generator<void, THREE.Group>;
  updateRoad(s: number, warming?: boolean): void;
  chunks: Map<number, THREE.Group>;
  decor: { pooled: number; created: number };
};

function worldFor(seed: number) {
  const gradient = { addColorStop() {} };
  const context = new Proxy({}, { get: (_, key) => key === "createLinearGradient" || key === "createRadialGradient" ? () => gradient : () => {} });
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) });
  vi.spyOn(THREE.TextureLoader.prototype, "load").mockImplementation(() => new THREE.Texture());
  const land = new Landscape(seed);
  land.road.ensure(12000);
  const world = new World(land, 1);
  return { land, world, built: world as unknown as Built };
}

const batchesOf = (group: THREE.Group) => group.userData.decor as DecorBatch[];
const everyBatch = (built: Built) => [...built.chunks.values()].flatMap(batchesOf);

/** The stations of the instances a mesh is really drawing, read back from its buffer. */
function drawn(batch: DecorBatch, mesh: THREE.InstancedMesh): number[] {
  if (batch.far && !mesh.visible) return [];
  const source = batch.stations.map((_, k) => Array.from(batch.matrices.subarray(k * 16, k * 16 + 16)).join());
  return Array.from({ length: mesh.count - batch.base }, (_, i) => {
    const k = source.indexOf(Array.from(mesh.instanceMatrix.array.slice((batch.base + i) * 16, (batch.base + i + 1) * 16)).join());
    expect(k).toBeGreaterThanOrEqual(0);
    return batch.stations[k];
  });
}

/** Holds every batch to the tier and both distance limits, instance by instance. */
function expectDecor(built: Built, carS: number, tier: number): Record<RoadsideFamily, number> {
  const count: Record<RoadsideFamily, number> = { stones: 0, grates: 0, markers: 0 };
  for (const batch of everyBatch(built)) {
    const radius = tier >= FAMILY_TIER[batch.family] ? DECOR_RADIUS[tier] : -1;
    const within = batch.stations.filter((s) => Math.abs(s - carS) <= radius);
    const near = drawn(batch, batch.near);
    const far = batch.far ? drawn(batch, batch.far) : [];
    expect([...near, ...far].sort((a, b) => a - b)).toEqual(within);
    count[batch.family] += within.length;
    if (!batch.far) continue;
    expect(near.filter((s) => Math.abs(s - carS) > 80)).toEqual([]);
    expect(far.filter((s) => Math.abs(s - carS) <= 80)).toEqual([]);
    expect(batch.near.geometry.userData.simple).toBeUndefined();
    expect(batch.far.geometry.userData.simple).toBe(true);
    expect(batch.near.boundingSphere && batch.far.boundingSphere).toBeTruthy();
  }
  return count;
}

const familiesBuilt = (built: Built) => [...new Set(everyBatch(built).map((b) => b.family))].sort();
const contents = (built: Built, c: number) => batchesOf(built.chunks.get(c)!)
  .map((b) => [b.family, b.stations.slice(), Array.from(b.matrices.subarray(0, b.stations.length * 16))]);

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("streamed decoration", () => {
  it("bounds every packed road surface and every marker post where they are drawn", () => {
    const { world, built } = worldFor(21);
    world.setRange(RANGES.extreme);
    const point = new THREE.Vector3(), matrix = new THREE.Matrix4();
    let packed = 0, markers = 0;
    for (let c = 1; c < 24; c++) {
      const chunk = built.buildChunk(c);
      for (const mesh of chunk.children) {
        if (!(mesh instanceof THREE.Mesh) || mesh instanceof THREE.InstancedMesh || !mesh.frustumCulled) continue;
        const geo = mesh.geometry as THREE.BufferGeometry;
        const position = geo.getAttribute("position");
        if (!geo.drawRange.count || position.array instanceof Float32Array) continue;
        const { scale, offset } = geo.userData.meshDecode as { scale: number[]; offset: number[] };
        let worst = -Infinity;
        for (let i = 0; i < position.count; i++) {
          point.set(offset[0] + position.getX(i) * scale[0], offset[1] + position.getY(i) * scale[1], offset[2] + position.getZ(i) * scale[2]);
          worst = Math.max(worst, point.distanceTo(geo.boundingSphere!.center) - geo.boundingSphere!.radius);
        }
        expect(worst, `${mesh.name} in chunk ${c}`).toBeLessThanOrEqual(1e-6);
        packed++;
      }
      const posts = chunk.getObjectByName("delineators") as THREE.InstancedMesh;
      const batch = batchesOf(chunk).find((b) => b.family === "markers");
      // lets the chunks left behind go back to the pool
      built.updateRoad(c * 100, false);
      if (!batch) continue;
      for (let i = 0; i < batch.stations.length; i++) {
        matrix.fromArray(batch.matrices, i * 16);
        expect(posts.boundingSphere!.containsPoint(point.setFromMatrixPosition(matrix)), `marker ${i} in chunk ${c}`).toBe(true);
        markers++;
      }
    }
    expect(packed).toBeGreaterThan(0);
    expect(markers).toBeGreaterThan(0);
    world.dispose();
  }, 60_000);

  it("keeps reflectors where they were and the added posts silent and tinted", () => {
    const { land, world, built } = worldFor(21);
    world.setRange(RANGES.extreme);
    let extras = 0;
    for (let c = 1; c < 40; c++) {
      const chunk = built.buildChunk(c);
      const fixtures = chunk.children.filter((o): o is THREE.InstancedMesh => o instanceof THREE.InstancedMesh && o.name === "delineators");
      const posts = fixtures[0];
      const refl = chunk.getObjectByName("delineator reflectors") as THREE.InstancedMesh;
      expect(posts.count).toBe(refl.count);
      expect(posts.instanceColor).toBeTruthy();
      const m = new THREE.Matrix4(), r = new THREE.Matrix4();
      for (let i = 0; i < refl.count; i++) {
        posts.getMatrixAt(i, m);
        refl.getMatrixAt(i, r);
        expect(r.elements[12]).toBe(m.elements[12]);
        expect(r.elements[14]).toBe(m.elements[14]);
        expect(r.elements[13]).toBeCloseTo(m.elements[13] - 0.17, 4);
        const x = m.elements[12] + chunk.position.x, z = m.elements[14] + chunk.position.z;
        const on = [c * 100, c * 100 + 50].some((s) => {
          const p = land.road.at(s);
          const [rx, rz] = rightOf(p.heading);
          return [-1, 1].some((side) => Math.hypot(x - p.x - rx * side * (p.halfWidth! + 2.5), z - p.z - rz * side * (p.halfWidth! + 2.5)) < 0.01);
        });
        expect(on).toBe(true);
      }
      built.updateRoad(c * 100, false);
      extras += batchesOf(chunk).find((b) => b.family === "markers")?.stations.length ?? 0;
    }
    expect(extras).toBeGreaterThan(0);
    world.dispose();
  }, 60_000);

  it("rebuilds the same decoration after eviction, from a bounded pool", () => {
    const { world, built } = worldFor(21);
    world.setRange(RANGES.extreme);
    const snapshot = () => [...built.chunks.keys()].filter((c) => c < 15).sort((a, b) => a - b).map((c) => [c, contents(built, c)]);
    built.updateRoad(0, true);
    const first = snapshot();
    expect(JSON.stringify(first).length).toBeGreaterThan(500);
    built.updateRoad(5000, true);
    built.updateRoad(0, true);
    expect(snapshot()).toEqual(first);
    const made = built.decor.created;
    for (let lap = 0; lap < 3; lap++) {
      built.updateRoad(5000, true);
      built.updateRoad(0, true);
    }
    expect(built.decor.created).toBe(made);
    expect(built.decor.pooled).toBeLessThanOrEqual(48);
    expect(built.decor.created).toBeGreaterThan(0);
    world.dispose();
  }, 60_000);

  it("takes nothing from the pool when a chunk is abandoned part built", () => {
    const { world, built } = worldFor(21);
    world.setRange(RANGES.extreme);
    built.updateRoad(0, true);
    built.updateRoad(5000, true);
    let yields = 0;
    for (const whole = built.buildChunkSteps(3); !whole.next().done;) yields++;
    built.updateRoad(5000, true);
    const pooled = built.decor.pooled, created = built.decor.created;
    const work = built.buildChunkSteps(3);
    for (let i = 0; i < yields; i++) expect(work.next().done).toBe(false);
    work.return(undefined as unknown as THREE.Group);
    expect(built.decor.pooled).toBe(pooled);
    expect(built.decor.created).toBe(created);
    world.dispose();
  }, 60_000);

  it("generates only the families the preset draws", () => {
    const { world, built } = worldFor(21);
    const probe = vi.spyOn((world as unknown as { footing: { groundY(x: number, z: number): unknown } }).footing, "groundY");
    const calls = (range: Range) => {
      world.setRange(range);
      probe.mockClear();
      built.buildChunk(3);
      return probe.mock.calls.length;
    };
    const reserved = built.decor.pooled;
    const low = calls(RANGES.near);
    expect(batchesOf(built.chunks.get(3)!)).toEqual([]);
    expect(built.decor.created).toBe(reserved);
    expect(built.decor.pooled).toBe(reserved);
    expect(calls(RANGES.extreme)).toBeGreaterThan(low);
    for (const [range, families] of [[RANGES.medium, ["stones"]], [RANGES.far, ["grates", "stones"]], [RANGES.extreme, ["grates", "markers", "stones"]]] as const) {
      world.setRange(range);
      for (let c = 1; c < 12; c++) built.buildChunk(c);
      expect(familiesBuilt(built)).toEqual(families);
    }
    world.dispose();
  }, 60_000);

  it("holds each family to its tier and distance limits with the car part way along a chunk", () => {
    const { world, built } = worldFor(21);
    const seen: Record<string, number>[] = [];
    for (const [tier, range] of [RANGES.near, RANGES.medium, RANGES.far, RANGES.extreme].entries()) {
      world.setRange(range);
      const total = { stones: 0, grates: 0, markers: 0 };
      for (let carS = 3007; carS < 3600; carS += 37) {
        built.updateRoad(carS, true);
        const count = expectDecor(built, carS, tier);
        for (const family of FAMILIES) total[family] += count[family];
      }
      seen.push(total);
    }
    expect(seen.map((t) => FAMILIES.filter((f) => t[f] > 0))).toEqual([[], ["stones"], ["stones", "grates"], FAMILIES]);
    // stepping back down hides what the higher preset built
    for (const [tier, range] of [[2, RANGES.far], [1, RANGES.medium], [0, RANGES.near]] as const) {
      world.setRange(range);
      built.updateRoad(3550, false);
      expectDecor(built, 3550, tier);
    }
    world.dispose();
  }, 60_000);

  it("fills in the added families a slice at a time after the preset is raised", () => {
    const { world, built } = worldFor(21);
    world.setRange(RANGES.near);
    built.updateRoad(3050, true);
    built.updateRoad(3050, true);
    expect(everyBatch(built)).toEqual([]);
    const chunks = built.chunks.size;
    const before = built.chunks.get(30)!;
    // A later replacement can immediately reuse this group for another station.
    const removed = vi.fn(() => before.parent);
    before.addEventListener("removed", removed);
    world.setRange(RANGES.extreme);
    const stale = () => [28, 29, 30, 31, 32].filter((c) => built.chunks.get(c)!.userData.decorTier !== 3);
    for (let frame = 0; frame < 20_000 && stale().length; frame++) {
      built.updateRoad(3050, false);
      expect(built.chunks.size).toBe(chunks);
    }
    expect(stale()).toEqual([]);
    expect(built.chunks.get(30)).not.toBe(before);
    expect(removed).toHaveReturnedWith(null);
    before.removeEventListener("removed", removed);
    expectDecor(built, 3050, 3);
    // chunks far beyond the decoration are left until the car gets near them
    expect(built.chunks.get(44)!.userData.decorTier).toBe(0);
    const fresh = worldFor(21);
    fresh.world.setRange(RANGES.extreme);
    fresh.built.buildChunk(30);
    expect(contents(built, 30)).toEqual(contents(fresh.built, 30));
    fresh.world.dispose();
    world.dispose();
  }, 60_000);
});
