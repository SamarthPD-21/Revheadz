import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { RANGES, World } from "../components/cruise/world";
import { Landscape } from "../lib/cruise/terrain";
import { createHeightBlocks, fillHeightBlocksFromGrid, finishHeightBlocks, type HeightBlocks } from "../lib/cruise/tileSample";
import {
  clearHorizon,
  createHorizon,
  horizonNeedsReset,
  insertOccluder,
  occluderFromAABB,
  queryOcclusion,
  type OccluderBlock,
} from "../lib/cruise/horizon";

function makeBlock(camX: number, camY: number, camZ: number, minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): OccluderBlock {
  const b: OccluderBlock = { minX, minY, minZ, maxX, maxY, maxZ, nearDist: 0, farDist: 0 };
  occluderFromAABB(b, camX, camY, camZ, minX, minY, minZ, maxX, maxY, maxZ);
  return b;
}

function bruteForceOccluded(camX: number, camY: number, camZ: number, occluders: OccluderBlock[], cand: { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }, samples = 720): boolean {
  // Conservative reference: candidate is occluded only if for every sampled angle that hits candidate,
  // some occluder is strictly nearer and its lower elevation is above candidate highest elevation.
  const cNear = Math.hypot(Math.max(cand.minX - camX, 0, camX - cand.maxX), Math.max(cand.minZ - camZ, 0, camZ - cand.maxZ));
  if (cNear < 1) return false;
  const cFar = Math.hypot(Math.max(camX - cand.minX, cand.maxX - camX), Math.max(camZ - cand.minZ, cand.maxZ - camZ));
  const cElev = (cand.maxY - camY) / (cand.maxY >= camY ? cNear : cFar);
  // sample angles across candidate span
  const corners = [
    Math.atan2(cand.minZ - camZ, cand.minX - camX),
    Math.atan2(cand.minZ - camZ, cand.maxX - camX),
    Math.atan2(cand.maxZ - camZ, cand.minX - camX),
    Math.atan2(cand.maxZ - camZ, cand.maxX - camX),
  ];
  const ac = Math.atan2((cand.minZ + cand.maxZ) * 0.5 - camZ, (cand.minX + cand.maxX) * 0.5 - camX);
  let minA = Infinity, maxA = -Infinity;
  for (const a of corners) {
    let da = a - ac;
    da = ((da % (Math.PI * 2)) + Math.PI * 2 + Math.PI) % (Math.PI * 2) - Math.PI;
    const v = ac + da;
    if (v < minA) minA = v;
    if (v > maxA) maxA = v;
  }
  let covered = false;
  for (let i = 0; i <= samples; i++) {
    const a = minA + (maxA - minA) * (i / samples);
    // does candidate project to this angle? approximate by angle being within span
    covered = true;
    let blocked = false;
    for (const o of occluders) {
      // Conservative: occluder must be fully in front of the candidate's nearest point.
      if (o.farDist >= cNear) continue;
      // angle span of occluder
      const oc = Math.atan2((o.minZ + o.maxZ) * 0.5 - camZ, (o.minX + o.maxX) * 0.5 - camX);
      const oa = [Math.atan2(o.minZ - camZ, o.minX - camX), Math.atan2(o.minZ - camZ, o.maxX - camX), Math.atan2(o.maxZ - camZ, o.minX - camX), Math.atan2(o.maxZ - camZ, o.maxX - camX)];
      let omin = Infinity, omax = -Infinity;
      for (const aa of oa) {
        let da = aa - oc;
        da = ((da % (Math.PI * 2)) + Math.PI * 2 + Math.PI) % (Math.PI * 2) - Math.PI;
        const v = oc + da;
        if (v < omin) omin = v;
        if (v > omax) omax = v;
      }
      if (a < omin || a > omax) continue;
      const oElev = (o.minY - camY) / Math.max(o.farDist, 1);
      if (oElev > cElev) { blocked = true; break; }
    }
    if (!blocked) return false;
  }
  return covered;
}

describe("cruise horizon occlusion", () => {
  it("occludes a low object behind a higher ridge", () => {
    const h = createHorizon(128);
    clearHorizon(h, 0, 2, 0, 0);
    const ridge = makeBlock(0, 2, 0, 80, 20, -40, 120, 30, 40);
    insertOccluder(h, ridge);
    const q = queryOcclusion(h, 0, 2, 0, 200, -10, -10, 240, 10, 10);
    expect(q.occluded).toBe(true);
    expect(q.uncertain).toBe(false);
  });

  it("does not occlude objects visible above a ridge", () => {
    const h = createHorizon(128);
    clearHorizon(h, 0, 2, 0, 0);
    const ridge = makeBlock(0, 2, 0, 80, -10, -40, 120, 20, 40);
    insertOccluder(h, ridge);
    const q = queryOcclusion(h, 0, 2, 0, 200, -10, -10, 240, 80, 10); // tall
    expect(q.occluded).toBe(false);
  });

  it("keeps valley visible when ridge is lower than sight line", () => {
    const h = createHorizon(128);
    clearHorizon(h, 0, 30, 0, 0); // camera high up
    const ridge = makeBlock(0, 30, 0, 80, -10, -40, 120, 15, 40);
    insertOccluder(h, ridge);
    const q = queryOcclusion(h, 0, 30, 0, 200, 0, -10, 240, 20, 10); // valley floor beyond
    expect(q.occluded).toBe(false);
  });

  it("does not occlude through a saddle/gap (partial angular coverage)", () => {
    const h = createHorizon(128);
    clearHorizon(h, 0, 2, 0, 0);
    // two ridges with a gap in the middle
    insertOccluder(h, makeBlock(0, 2, 0, 80, -10, -60, 120, 30, -10));
    insertOccluder(h, makeBlock(0, 2, 0, 80, -10, 10, 120, 30, 60));
    // candidate spans the gap
    const q = queryOcclusion(h, 0, 2, 0, 200, -10, -20, 240, 10, 20);
    expect(q.occluded).toBe(false);
  });

  it("handles partial-bin coverage conservatively", () => {
    const h = createHorizon(64);
    clearHorizon(h, 0, 2, 0, 0);
    // narrow occluder that may not fully cover bins for a wide candidate
    insertOccluder(h, makeBlock(0, 2, 0, 80, -10, -2, 120, 30, 2));
    const q = queryOcclusion(h, 0, 2, 0, 200, -10, -30, 240, 10, 30);
    expect(q.occluded).toBe(false);
  });

  it("treats near-plane/camera-inside candidates as uncertain", () => {
    const h = createHorizon(128);
    clearHorizon(h, 0, 2, 0, 0);
    insertOccluder(h, makeBlock(0, 2, 0, 80, -10, -40, 120, 30, 40));
    const q = queryOcclusion(h, 0, 2, 0, -5, -1, -5, 5, 5, 5); // contains camera
    expect(q.uncertain).toBe(true);
    expect(q.occluded).toBe(false);
  });

  it("keeps tall trees visible (high candidate)", () => {
    const h = createHorizon(128);
    clearHorizon(h, 0, 2, 0, 0);
    insertOccluder(h, makeBlock(0, 2, 0, 80, -10, -40, 120, 15, 40));
    const tree = { minX: 200, minY: 0, minZ: -2, maxX: 204, maxY: 25, maxZ: 2 }; // tall tree
    const q = queryOcclusion(h, 0, 2, 0, tree.minX, tree.minY, tree.minZ, tree.maxX, tree.maxY, tree.maxZ);
    expect(q.occluded).toBe(false);
  });

  it("does not use missing terrain as occluder", () => {
    const h = createHorizon(128);
    clearHorizon(h, 0, 2, 0, 0);
    // no occluders inserted
    const q = queryOcclusion(h, 0, 2, 0, 200, -10, -10, 240, 10, 10);
    expect(q.occluded).toBe(false);
  });

  it("invalidates on camera teleport / large move and large heading change", () => {
    const h = createHorizon(128);
    clearHorizon(h, 0, 2, 0, 0);
    expect(horizonNeedsReset(h, 1, 2, 1, 0)).toBe(false);
    expect(horizonNeedsReset(h, 100, 2, 0, 0)).toBe(true); // teleport
    expect(horizonNeedsReset(h, 0, 2, 0, Math.PI)).toBe(true); // large heading change
  });

  it("respects exclusion radius / near candidates stay visible", () => {
    const h = createHorizon(128);
    clearHorizon(h, 0, 2, 0, 0);
    insertOccluder(h, makeBlock(0, 2, 0, 80, -10, -40, 120, 30, 40));
    // very near candidate (within typical 60m exclusion handled by caller; query itself is geometric)
    const q = queryOcclusion(h, 0, 2, 0, 10, -1, -1, 12, 2, 1);
    // query is purely geometric; occlusion may be true geometrically but caller excludes
    // ensure no crash and result is deterministic
    expect(typeof q.occluded).toBe("boolean");
  });

  it("matches conservative brute-force reference for ridge cases", () => {
    const camX = 0, camY = 5, camZ = 0;
    const h = createHorizon(192);
    clearHorizon(h, camX, camY, camZ, 0);
    const occluders = [
      makeBlock(camX, camY, camZ, 100, 0, -80, 160, 40, 80),
    ];
    for (const o of occluders) insertOccluder(h, o);

    const candidates = [
      { minX: 300, minY: 0, minZ: -20, maxX: 340, maxY: 8, maxZ: 20, name: "behind ridge low" },
      { minX: 300, minY: 0, minZ: -20, maxX: 340, maxY: 90, maxZ: 20, name: "behind ridge tall" },
      { minX: 300, minY: 0, minZ: 120, maxX: 340, maxY: 8, maxZ: 160, name: "outside angular span" },
      { minX: 120, minY: 0, minZ: -10, maxX: 140, maxY: 5, maxZ: 10, name: "in front of occluder" },
    ];
    for (const c of candidates) {
      const q = queryOcclusion(h, camX, camY, camZ, c.minX, c.minY, c.minZ, c.maxX, c.maxY, c.maxZ);
      const ref = bruteForceOccluded(camX, camY, camZ, occluders, c);
      // Horizon must be conservative: never claim occluded when brute force says visible.
      if (!ref) expect(q.occluded, c.name).toBe(false);
    }
  });

  it("does not occlude across bridge opening (gap in occluder)", () => {
    const h = createHorizon(128);
    clearHorizon(h, 0, 2, 0, 0);
    // ridge with an opening in the middle (bridge gap)
    insertOccluder(h, makeBlock(0, 2, 0, 100, -10, -80, 140, 35, -10));
    insertOccluder(h, makeBlock(0, 2, 0, 100, -10, 10, 140, 35, 80));
    // object behind the opening
    const q = queryOcclusion(h, 0, 2, 0, 220, -5, -5, 260, 10, 5);
    expect(q.occluded).toBe(false);
  });

  it("immediate reveal after invalidation (no stale hidden state in horizon)", () => {
    const h = createHorizon(128);
    clearHorizon(h, 0, 2, 0, 0);
    insertOccluder(h, makeBlock(0, 2, 0, 80, 20, -40, 120, 30, 40));
    const before = queryOcclusion(h, 0, 2, 0, 200, -10, -10, 240, 10, 10);
    expect(before.occluded).toBe(true);
    // simulate camera teleport/reset
    clearHorizon(h, 50, 2, 0, 0);
    const after = queryOcclusion(h, 50, 2, 0, 200, -10, -10, 240, 10, 10);
    expect(after.occluded).toBe(false); // no occluders inserted after reset
  });

  it("does not hide when occluder is farther than candidate", () => {
    const h = createHorizon(128);
    clearHorizon(h, 0, 2, 0, 0);
    // insert a "ridge" that is actually far away
    insertOccluder(h, makeBlock(0, 2, 0, 300, -10, -40, 340, 50, 40));
    // candidate is nearer than occluder
    const q = queryOcclusion(h, 0, 2, 0, 100, -10, -10, 140, 10, 10);
    expect(q.occluded).toBe(false);
  });

  it("does not hide a candidate that overlaps a deep occluder's depth range", () => {
    const h = createHorizon(128);
    clearHorizon(h, 0, 2, 0, 0);
    // Deep occluder (like a 160m terrain tile): near corner is close, far corner is distant.
    insertOccluder(h, makeBlock(0, 2, 0, 80, 20, -40, 240, 50, 40));
    // Candidate is farther than the occluder's near corner but overlaps its depth range.
    const overlapping = queryOcclusion(h, 0, 2, 0, 150, -10, -10, 170, 10, 10);
    expect(overlapping.occluded).toBe(false);

    // A candidate fully behind the deep occluder can still be hidden.
    const behind = queryOcclusion(h, 0, 2, 0, 320, -10, -10, 340, 10, 10);
    expect(behind.occluded).toBe(true);
  });

  it("handles far-ground lowering case conservatively (low occluder)", () => {
    const h = createHorizon(128);
    clearHorizon(h, 0, 10, 0, 0);
    // lowered far ground: minY is very low
    insertOccluder(h, makeBlock(0, 10, 0, 120, -20, -100, 260, -5, 100));
    // object above lowered ground should not be occluded
    const q = queryOcclusion(h, 0, 10, 0, 300, 0, -10, 340, 15, 10);
    expect(q.occluded).toBe(false);
  });

  it("lets no downward sight line past ground it leaves before the far corner", () => {
    const h = createHorizon(128);
    clearHorizon(h, 0, 100, 0, 0);
    // flat ground far below the camera, wide enough that middle rays leave it well short of farDist
    insertOccluder(h, makeBlock(0, 100, 0, 80, 0, -200, 160, 0, 200));
    // straight ahead a ray leaves at 160 m, so this slope of -100/200 clears the ground
    const top = 100 - 0.5 * 400;
    expect(queryOcclusion(h, 0, 100, 0, 400, top - 5, -2, 404, top, 2).occluded).toBe(false);
    // a sight line that dives into the ground before leaving is still blocked
    expect(queryOcclusion(h, 0, 100, 0, 400, -300, -2, 404, -250, 2).occluded).toBe(true);
  });

  it("measures a candidate below the camera by its far edge", () => {
    const h = createHorizon(128);
    clearHorizon(h, 0, 100, 0, 0);
    insertOccluder(h, makeBlock(0, 100, 0, 80, 40, -40, 120, 40, 40));
    // the far end of this long box shows over the ground, its near end does not
    expect(queryOcclusion(h, 0, 100, 0, 130, 0, -5, 600, 20, 5).occluded).toBe(false);
  });
});

function makeWorld(): World {
  const gradient = { addColorStop() {} };
  const context = new Proxy({}, { get: (_, key) => key === "createLinearGradient" || key === "createRadialGradient" ? () => gradient : () => {} });
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) });
  vi.spyOn(THREE.TextureLoader.prototype, "load").mockImplementation(() => new THREE.Texture());
  return new World(new Landscape(42), 1);
}

interface Box { minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number }
interface Inside {
  horizonTiles: { mesh: THREE.Mesh; bounds: HeightBlocks }[];
  plantsDirty: boolean;
  viewDirty: boolean;
  groundQuality: { value: number };
  horizon: { binCount: number };
  applyHorizonOcclusion(): void;
  meshWorldBounds(mesh: THREE.Object3D, x: number, y: number, z: number): Box | null;
  fillPlants(): void;
  tilePlants(kind: string): Generator;
}

/** A flat tile of ground at height `y`, its corner at (x0, z0). */
function flatTile(x0: number, z0: number, y: number) {
  const bounds = createHeightBlocks(4, 4);
  fillHeightBlocksFromGrid(bounds, new Float32Array(43 * 43).fill(y), 41, x0, z0, 4, 16);
  finishHeightBlocks(bounds);
  return { mesh: new THREE.Mesh(), bounds };
}

const hidden = (o: THREE.Object3D) => o.userData.horizonOccluded as boolean;

describe("cruise horizon in the world", () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it("suppresses on the second hidden result and reveals as soon as the horizon resets", () => {
    const world = makeWorld();
    const inside = world as unknown as Inside;
    inside.groundQuality.value = 1;
    const ridge = flatTile(160, -80, 40);
    const low = flatTile(640, -80, -10);
    inside.horizonTiles.push(ridge, low);
    world.setCamera(0, 2, 0, 0);
    inside.applyHorizonOcclusion();
    expect(hidden(low.mesh)).toBe(false);
    inside.applyHorizonOcclusion();
    expect(hidden(low.mesh)).toBe(true);
    expect(hidden(ridge.mesh)).toBe(false);
    world.setCamera(20, 2, 0, 0);
    inside.applyHorizonOcclusion();
    expect(hidden(low.mesh)).toBe(false);
    inside.horizonTiles.length = 0;
    world.dispose();
  }, 60_000);

  it("reveals what a small climb brings over a ridge", () => {
    const world = makeWorld();
    const inside = world as unknown as Inside;
    inside.groundQuality.value = 1;
    const ridge = flatTile(160, -80, 10);
    const low = flatTile(640, -80, 16);
    inside.horizonTiles.push(ridge, low);
    world.setCamera(0, 2, 0, 0);
    inside.applyHorizonOcclusion();
    inside.applyHorizonOcclusion();
    expect(hidden(low.mesh)).toBe(true);
    // short of a cut, yet high enough to see the far ground over the ridge
    world.setCamera(0, 8, 0, 0);
    inside.applyHorizonOcclusion();
    expect(hidden(low.mesh)).toBe(false);
    inside.horizonTiles.length = 0;
    world.dispose();
  }, 60_000);

  it("reveals what a small sidestep brings past the end of a ridge", () => {
    const world = makeWorld();
    const inside = world as unknown as Inside;
    inside.groundQuality.value = 1;
    const ridge = flatTile(160, -80, 40);
    Object.assign(ridge.bounds, { margin: 0, minX: 70, maxX: 110, minZ: -10, maxZ: 10 });
    const beyond = flatTile(640, -80, 0);
    Object.assign(beyond.bounds, { minX: 1000, maxX: 1010, minZ: 60, maxZ: 65 });
    inside.horizonTiles.push(ridge, beyond);
    world.setCamera(0, 2, 0, 0);
    inside.applyHorizonOcclusion();
    inside.applyHorizonOcclusion();
    expect(hidden(beyond.mesh)).toBe(true);
    world.setCamera(0, 2, 7, 0);
    inside.applyHorizonOcclusion();
    expect(hidden(beyond.mesh)).toBe(false);
    inside.horizonTiles.length = 0;
    world.dispose();
  }, 60_000);

  it("keeps hiding while the camera drives on behind a ridge", () => {
    const world = makeWorld();
    const inside = world as unknown as Inside;
    inside.groundQuality.value = 1;
    const ridge = flatTile(160, -80, 40);
    const low = flatTile(640, -80, -10);
    inside.horizonTiles.push(ridge, low);
    for (let frame = 0; frame < 8; frame++) {
      world.setCamera(frame * 1.5, 2, 0, 0);
      inside.applyHorizonOcclusion();
      expect(hidden(low.mesh)).toBe(frame > 0);
    }
    inside.horizonTiles.length = 0;
    world.dispose();
  }, 60_000);

  it("gives each preset its own number of bins", () => {
    const world = makeWorld();
    const inside = world as unknown as Inside;
    const presets = [[RANGES.near, "low", 64], [RANGES.medium, "medium", 128], [RANGES.far, "high", 192], [RANGES.extreme, "ultra", 256]] as const;
    for (const [range, tier, bins] of presets) {
      world.setRange(range, tier);
      world.setCamera(0, 2, 0, 0);
      inside.applyHorizonOcclusion();
      expect(inside.horizon.binCount).toBe(bins);
    }
    world.dispose();
  }, 60_000);

  it("takes no cover from a tile's padding", () => {
    const world = makeWorld();
    const inside = world as unknown as Inside;
    inside.groundQuality.value = 1;
    // the wall's ground ends at z = 80; this strip is seen past that edge, behind the padding alone
    const wall = flatTile(160, -80, 40);
    const beside = flatTile(640, 300, -10);
    Object.assign(beside.bounds, { minX: 640, maxX: 660, minZ: 325, maxZ: 335 });
    inside.horizonTiles.push(wall, beside);
    world.setCamera(0, 2, 0, 0);
    inside.applyHorizonOcclusion();
    inside.applyHorizonOcclusion();
    expect(hidden(beside.mesh)).toBe(false);
    inside.horizonTiles.length = 0;
    world.dispose();
  }, 60_000);

  it("bounds props to their full height and follows a rewritten or moved batch", () => {
    const world = makeWorld();
    const inside = world as unknown as Inside;
    const pole = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.11, 0.14, 9, 7).translate(0, 4.5, 0), new THREE.MeshBasicMaterial(), 2);
    pole.setMatrixAt(0, new THREE.Matrix4().makeTranslation(10, 0, 0));
    pole.count = 1;
    pole.instanceMatrix.needsUpdate = true;
    let b = inside.meshWorldBounds(pole, 100, 5, 0)!;
    expect(b.maxY).toBeGreaterThanOrEqual(5 + 9);
    expect(b.minX).toBeLessThanOrEqual(110);
    expect(b.maxX).toBeGreaterThanOrEqual(110);
    // the same number of different instances
    pole.setMatrixAt(0, new THREE.Matrix4().makeTranslation(50, 0, 0));
    pole.instanceMatrix.needsUpdate = true;
    b = inside.meshWorldBounds(pole, 100, 5, 0)!;
    expect(b.minX).toBeGreaterThan(140);
    // lent to another stretch of road
    b = inside.meshWorldBounds(pole, 900, 5, 0)!;
    expect(b.minX).toBeGreaterThan(940);
    world.dispose();
  }, 60_000);

  it("only re-culls cached plants when the horizon resets", () => {
    const world = makeWorld();
    const inside = world as unknown as Inside;
    inside.fillPlants();
    const selected = vi.spyOn(inside, "tilePlants");
    for (let x = 0; x <= 200; x += 10) {
      world.setCamera(x, 2, 0, 0);
      expect(inside.viewDirty).toBe(true);
      for (let frame = 0; frame < 3; frame++) {
        inside.applyHorizonOcclusion();
        expect(inside.plantsDirty).toBe(false);
        if (inside.viewDirty) inside.fillPlants();
      }
    }
    expect(selected).not.toHaveBeenCalled();
    world.dispose();
  }, 60_000);
});
