import { treeGeometry } from "../components/cruise/trees";
import { IMPOSTOR_SIZE } from "../components/cruise/impostors";
import { bridgeAt } from "../lib/cruise/verge";
import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { World, PLANT_RADIUS, RANGES, type TileData } from "../components/cruise/world";
import { GroundProbe } from "../lib/cruise/ground";
import { rightOf, sectionDrop, surfaceY } from "../lib/cruise/road";
import { Landscape, ROAD_MARGIN, RoadDistance, TERRAIN_VERSION, WILD_M, roadsideClearance } from "../lib/cruise/terrain";

function worldFor(land: Landscape) {
  const gradient = { addColorStop() {} };
  const context = new Proxy({}, { get: (_, key) => key === "createLinearGradient" || key === "createRadialGradient" ? () => gradient : () => {} });
  vi.stubGlobal("document", { createElement: () => ({ getContext: () => context }) });
  vi.spyOn(THREE.TextureLoader.prototype, "load").mockImplementation(() => new THREE.Texture());
  return new World(land, 1);
}

type BuiltWorld = {
  buildTile(ix: number, iz: number): void;
  buildChunk(c: number): THREE.Group;
  buildFar(ix: number, iz: number): void;
  roadGrew(from: number): void;
  tiles: Map<string, { mesh: THREE.Mesh; plants: Record<keyof typeof PLANT_RADIUS, number[]> }>;
  far: THREE.Mesh;
};

const triangleHeight = (land: Landscape, dist: RoadDistance, x: number, z: number, spacing: number) => {
  const ix = Math.floor(x / spacing), iz = Math.floor(z / spacing);
  const u = x / spacing - ix, v = z / spacing - iz;
  const h = (i: number, j: number) => {
    const nx = (ix + i) * spacing, nz = (iz + j) * spacing;
    const [d, y] = dist.terrainQuery(nx, nz);
    return land.ground(nx, nz, d, y, spacing, dist.lastS, dist.lastD).y;
  };
  return u + v <= 1 ? h(0, 0) * (1 - u - v) + h(1, 0) * u + h(0, 1) * v : h(1, 1) * (u + v - 1) + h(0, 1) * (1 - u) + h(1, 0) * (1 - v);
};

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("road clearance", () => {
  it("keeps near and far terrain triangles beneath lanes and shoulders across seeds and districts", () => {
    for (const seed of [1, 7, 21, 42, 97, 1337, 2026, 98765]) {
      const land = new Landscape(seed);
      land.road.ensure(55000);
      const dist = new RoadDistance(land.road);
      const probe = new GroundProbe(land);
      for (let district = 0; district < 3; district++) {
        for (const at of [143.7, 1500.3, 3333.3, 7200.7, 9000.3, 17700.9]) {
          const p = land.road.at(district * 18000 + at);
          const [rx, rz] = rightOf(p.heading);
          dist.prepare(p.x - 80, p.z - 80, p.x + 80, p.z + 80, WILD_M);
          for (const d of [-p.halfWidth! - 1.8, -p.halfWidth!, 0, p.halfWidth!, p.halfWidth! + 1.8]) {
            const x = p.x + rx * d, z = p.z + rz * d;
            const ceiling = surfaceY(p, d) + sectionDrop(d, p.halfWidth) - ROAD_MARGIN;
            for (const spacing of [4, 50]) {
              expect(triangleHeight(land, dist, x, z, spacing), `seed ${seed}, s ${district * 18000 + at}, d ${d}, spacing ${spacing}`).toBeLessThanOrEqual(ceiling);
            }
            expect(probe.groundY(x, z).y).toBeLessThanOrEqual(ceiling);
          }
        }
      }
    }
  }, 60_000);

  it("projects between road samples rather than measuring distance to their endpoints", () => {
    const land = new Landscape(21);
    const p = land.road.at(9000.99);
    const dist = new RoadDistance(land.road);
    dist.prepare(p.x - 10, p.z - 10, p.x + 10, p.z + 10, 40);
    const [d, y] = dist.terrainQuery(p.x, p.z);
    expect(d).toBeLessThan(0.01);
    expect(y).toBeCloseTo(p.y, 3);
    expect(dist.lastS).toBeCloseTo(9000.99, 2);
  });

  it("includes both tree silhouettes, distant cards and maximum wind in plant footprints", () => {
    for (const kind of ["pine", "broad", "bush"] as const) {
      const geometry = treeGeometry(kind);
      const decode = geometry.userData.meshDecode as { offset: [number, number, number]; scale: [number, number, number] } | undefined;
      const read = (attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, i: number, c: number) => {
        const raw = attr.getComponent(i, c);
        return decode ? decode.offset[c] + raw * decode.scale[c] : raw;
      };
      for (const attribute of ["position", "positionOther"]) {
        const p = geometry.getAttribute(attribute) as THREE.BufferAttribute;
        for (let i = 0; i < p.count; i++) {
          const y = read(p, i, 1);
          const wind = Math.max(0, y - 0.8) * 0.035 * 2.6 * Math.hypot(1.3, 0.7);
          expect(Math.hypot(read(p, i, 0), read(p, i, 2)) + wind).toBeLessThanOrEqual(PLANT_RADIUS[kind]);
        }
      }
      const [width, height, bottom] = IMPOSTOR_SIZE[kind];
      const wind = Math.max(0, bottom + height - 0.8) * 0.035 * 2.6 * Math.hypot(1.3, 0.7);
      expect(width / 2 + wind).toBeLessThanOrEqual(PLANT_RADIUS[kind]);
      geometry.dispose();
    }
  });

  it("keeps every plant footprint outside the shoulder, including distant tree cards", () => {
    let count = 0;
    for (const seed of [1, 21, 97]) {
      const land = new Landscape(seed);
      land.road.ensure(40000);
      const world = worldFor(land);
      const built = world as unknown as BuiltWorld;
      const dist = new RoadDistance(land.road);
      for (const s of [1500, 5200, 6200, 7200, 8200, 9200, 10400, 21000, 27000]) {
        const p = land.road.at(s);
        const ix = Math.floor(p.x / 160), iz = Math.floor(p.z / 160);
        built.buildTile(ix, iz);
        dist.prepare(ix * 160, iz * 160, (ix + 1) * 160, (iz + 1) * 160, WILD_M);
        const tile = built.tiles.get(`${ix},${iz}`)!;
        for (const kind of Object.keys(PLANT_RADIUS) as (keyof typeof PLANT_RADIUS)[]) {
          const plants = tile.plants[kind];
          for (let i = 0; i < plants.length; i += 8) {
            const [d] = dist.terrainQuery(plants[i], plants[i + 2]);
            expect(d).toBeGreaterThanOrEqual(roadsideClearance(dist.halfWidth, PLANT_RADIUS[kind] * plants[i + 4]) - 0.001);
            count++;
          }
        }
      }
      world.dispose();
    }
    expect(count).toBeGreaterThan(100);
  }, 60_000);


  it("keeps roadside fixtures outside the shoulder through curves and highways", () => {
    const land = new Landscape(21);
    land.road.ensure(30000);
    const world = worldFor(land);
    const built = world as unknown as BuiltWorld;
    const dist = new RoadDistance(land.road);
    const m = new THREE.Matrix4();
    let count = 0;
    for (const s of [1500, 3333, 7200, 9000, 18750, 27000]) {
      const p = land.road.at(s);
      dist.prepare(p.x - 200, p.z - 200, p.x + 200, p.z + 200, WILD_M);
      const chunk = built.buildChunk(Math.floor(s / 100));
      chunk.traverse((o) => {
        if (!(o instanceof THREE.InstancedMesh) || ["bridge piers", "expansion joints", "bend rumble strips"].includes(o.name)) return;
        const vertices = o.geometry.getAttribute("position");
        let radius = 0;
        for (let i = 0; i < vertices.count; i++) radius = Math.max(radius, Math.hypot(vertices.getX(i), vertices.getZ(i)));
        for (let i = 0; i < o.count; i++) {
          o.getMatrixAt(i, m);
          if (o.name === "distance markers and gantries" && m.elements[5] < 1 && m.elements[13] + chunk.position.y - land.road.at(s).y > 6) continue;
          const [d] = dist.terrainQuery(m.elements[12] + chunk.position.x, m.elements[14] + chunk.position.z);
          expect(d).toBeGreaterThanOrEqual(roadsideClearance(dist.halfWidth, radius) - 0.02);
          count++;
        }
      });
    }
    expect(count).toBeGreaterThan(40);
    world.dispose();
  }, 60_000);

  it("keeps the drawn far mesh below the road at every range and on mobile", () => {
    const land = new Landscape(42);
    land.road.ensure(24000);
    const world = worldFor(land);
    const built = world as unknown as BuiltWorld;
    const p = land.road.at(9000.3);
    for (const [i, range] of [...Object.values(RANGES), RANGES.extreme].entries()) {
      vi.stubGlobal("matchMedia", () => ({ matches: i === 4 }));
      world.setRange(range);
      built.buildFar(Math.floor(p.x / 160), Math.floor(p.z / 160));
      const far = built.far;
      const vertices = far.geometry.getAttribute("position");
      const n = Math.round(Math.sqrt(vertices.count));
      const fx = (p.x - far.position.x) / 50, fz = (p.z - far.position.z) / 50;
      const x = Math.floor(fx), z = Math.floor(fz), u = fx - x, v = fz - z;
      const h = (a: number, b: number) => vertices.getY((z + b) * n + x + a);
      const y = u + v <= 1 ? h(0, 0) * (1 - u - v) + h(1, 0) * u + h(0, 1) * v : h(1, 1) * (u + v - 1) + h(0, 1) * (1 - u) + h(1, 0) * (1 - v);
      expect(y).toBeLessThan(p.y - ROAD_MARGIN);
      if (i === 4) expect(n).toBe(89);
    }
    world.dispose();
  }, 60_000);

  it("shares border heights between adjacent tiles and closes the LOD rim", () => {
    const land = new Landscape(21);
    land.road.ensure(5000);
    const world = worldFor(land);
    const built = world as unknown as BuiltWorld;
    const p = land.road.at(3333);
    const ix = Math.floor(p.x / 160), iz = Math.floor(p.z / 160);
    built.buildTile(ix, iz);
    built.buildTile(ix + 1, iz);
    const a = built.tiles.get(`${ix},${iz}`)!.mesh.geometry.getAttribute("position");
    const b = built.tiles.get(`${ix + 1},${iz}`)!.mesh.geometry.getAttribute("position");
    const an = built.tiles.get(`${ix},${iz}`)!.mesh.geometry.getAttribute("normal");
    const bn = built.tiles.get(`${ix + 1},${iz}`)!.mesh.geometry.getAttribute("normal");
    const aDecode = (built.tiles.get(`${ix},${iz}`)!.mesh.geometry.userData.meshDecode ?? { offset: [0, 0, 0], scale: [1, 1, 1] }) as { offset: [number, number, number]; scale: [number, number, number] };
    const dec = (attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, i: number, c: number, d = aDecode) => d.offset[c] + attr.getComponent(i, c) * d.scale[c];
    for (let j = 0; j < 41; j++) {
      expect(a.getY(j * 41 + 40)).toBe(b.getY(j * 41));
      for (const axis of [0, 1, 2]) expect(an.getComponent(j * 41 + 40, axis)).toBe(bn.getComponent(j * 41, axis));
    }
    built.buildTile(ix, iz + 1);
    const north = built.tiles.get(`${ix},${iz + 1}`)!.mesh.geometry;
    for (let i = 0; i < 41; i++) {
      expect(a.getY(40 * 41 + i)).toBe(north.getAttribute("position").getY(i));
      for (const axis of [0, 1, 2]) expect(an.getComponent(40 * 41 + i, axis)).toBe(north.getAttribute("normal").getComponent(i, axis));
    }
    expect(a.count).toBe(41 * 41 + 160);
    const dist = new RoadDistance(land.road);
    dist.prepare(ix * 160 - 100, iz * 160 - 100, (ix + 1) * 160 + 100, (iz + 1) * 160 + 100, WILD_M);
    for (let i = 41 * 41; i < a.count; i++) {
      const y = dec(a, i, 1);
      expect(Number.isFinite(y)).toBe(true);
      const x = dec(a, i, 0), z = dec(a, i, 2);
      expect(x <= -16 || x >= 176 || z <= -16 || z >= 176).toBe(true);
      const terrain = triangleHeight(land, dist, ix * 160 + x, iz * 160 + z, 50) - 0.6;
      expect(y - terrain).toBeLessThan(0.001);
    }
    world.dispose();
  });

  it("invalidates older layouts and queued placements while retaining ground until replacement", () => {
    const land = new Landscape(21);
    land.road.ensure(2000);
    const world = worldFor(land);
    const built = world as unknown as BuiltWorld;
    const p = land.road.at(1500);
    const ix = Math.floor(p.x / 160), iz = Math.floor(p.z / 160), key = `${ix},${iz}`;
    built.buildTile(ix, iz);
    const saved = world.takeFresh()[0].data;
    world.prime(new Map([[key, { ...saved, version: TERRAIN_VERSION - 1, hs: new Float32Array(saved.hs.length).fill(10000) } satisfies TileData]]));
    built.buildTile(ix, iz);
    expect(world.takeFresh()[0].data.hs[0]).toBeLessThan(10000);
    built.buildTile(ix, iz);
    const previous = built.tiles.get(key);
    built.roadGrew(0);
    expect(world.takeFresh()).toEqual([]);
    expect(built.tiles.get(key)).toBe(previous);
    built.buildTile(ix, iz);
    expect(built.tiles.get(key)).not.toBe(previous);
    expect(world.takeFresh()).toHaveLength(1);
    world.dispose();
  }, 60000);
});

describe("roadside earthwork meshes", () => {
  it("closes each approach with a banked abutment seated below the terrain", () => {
    for (const seed of [21, 42, 87]) {
      const land = new Landscape(seed);
      land.road.ensure(5000);
      const bridge = (s: number) => {
        const p = land.road.at(s);
        return bridgeAt(p, (x, z) => land.hills(x, z), (x, z) => land.supportHeight(x, z));
      };
      let transition = 0;
      for (let s = 1000; s < 4500; s += 2) {
        if (bridge(s) !== bridge(s + 2)) { transition = s; break; }
      }
      expect(transition).toBeGreaterThan(0);
      const world = worldFor(land);
      const chunk = (world as unknown as BuiltWorld).buildChunk(Math.floor(transition / 100));
      const piers = chunk.getObjectByName("bridge piers") as THREE.InstancedMesh;
      const matrix = new THREE.Matrix4();
      const probe = new GroundProbe(land);
      let found = false;
      for (let i = 0; i < piers.count; i++) {
        piers.getMatrixAt(i, matrix);
        if (Math.abs(Math.hypot(matrix.elements[0], matrix.elements[2]) - 1.2) > 0.001) continue;
        found = true;
        const centre = new THREE.Vector3().setFromMatrixPosition(matrix).add(chunk.position);
        for (const side of [-1, 1]) {
          const bottom = new THREE.Vector3(0, -0.5, side * 0.5).applyMatrix4(matrix).add(chunk.position);
          const top = new THREE.Vector3(0, 0.5, side * 0.5).applyMatrix4(matrix).add(chunk.position);
          expect(bottom.y).toBeLessThan(probe.groundY(bottom.x, bottom.z).y);
          expect(top.y).toBeGreaterThan(probe.groundY(top.x, top.z).y);
        }
        const [rx, rz] = rightOf(land.road.at(transition).heading);
        const left = new THREE.Vector3(0, 0.5, -0.5).applyMatrix4(matrix);
        const right = new THREE.Vector3(0, 0.5, 0.5).applyMatrix4(matrix);
        expect((right.x - left.x) * rx + (right.z - left.z) * rz).toBeGreaterThan(10);
        expect(Number.isFinite(centre.y)).toBe(true);
      }
      expect(found).toBe(true);
      world.dispose();
    }
  });

  it("plants barrier posts on the same verge that supports the car", () => {
    const land = new Landscape(21);
    land.road.ensure(12000);
    const world = worldFor(land);
    const built = world as unknown as BuiltWorld;
    const probe = new GroundProbe(land);
    const matrix = new THREE.Matrix4();
    let count = 0;
    for (const s of [1500, 3300, 9200]) {
      const chunk = built.buildChunk(Math.floor(s / 100));
      for (const name of ["barrier posts", "timber posts"]) {
        const posts = chunk.getObjectByName(name) as THREE.InstancedMesh;
        for (let i = 0; i < posts.count; i++) {
          posts.getMatrixAt(i, matrix);
          const x = matrix.elements[12] + chunk.position.x;
          const z = matrix.elements[14] + chunk.position.z;
          const y = matrix.elements[13] + chunk.position.y;
          expect(Math.abs(y - probe.at(x, z).y)).toBeLessThan(0.03);
          count++;
        }
      }
      const bank = chunk.getObjectByName("road earthwork") as THREE.Mesh;
      const deck = chunk.getObjectByName("bridge deck") as THREE.Mesh | undefined;
      const vertices = (geometry: THREE.BufferGeometry) => geometry.index?.count ?? geometry.getAttribute("position").count;
      expect(vertices(bank.geometry) + (deck ? vertices(deck.geometry) : 0)).toBeGreaterThanOrEqual(1200);
    }
    expect(count).toBeGreaterThan(0);
    world.dispose();
  });
});

it("supports high decks with piers that end at the terrain triangles", () => {
  const land = new Landscape(1);
  land.road.ensure(18000);
  let at = 0;
  for (let s = 200; s < 18000; s += 100) {
    const p = land.road.at(s);
    if (bridgeAt(p, (x, z) => land.hills(x, z), (x, z) => land.supportHeight(x, z)) && p.y - land.hills(p.x, p.z) > 15) { at = s; break; }
  }
  expect(at).toBeGreaterThan(0);
  const world = worldFor(land);
  const chunk = (world as unknown as BuiltWorld).buildChunk(Math.floor(at / 100));
  expect(chunk.getObjectByName("bridge deck")).toBeTruthy();
  const piers = chunk.getObjectByName("bridge piers") as THREE.InstancedMesh;
  expect(piers.count).toBeGreaterThan(0);
  const probe = new GroundProbe(land);
  const matrix = new THREE.Matrix4();
  for (let i = 0; i < piers.count; i++) {
    piers.getMatrixAt(i, matrix);
    const x = matrix.elements[12] + chunk.position.x;
    const z = matrix.elements[14] + chunk.position.z;
    const bottom = matrix.elements[13] + chunk.position.y - matrix.elements[5] / 2;
    expect(Math.abs(bottom - probe.groundY(x, z).y)).toBeLessThan(0.01);
  }
  world.dispose();
});


it("uses the terrain for mountain cuts and decks only for deep valley gaps", () => {
  const land = new Landscape(7);
  land.road.ensure(18000);
  const world = worldFor(land);
  const built = world as unknown as BuiltWorld;
  let bridgeS = 0;
  for (let s = 0; s < 4000; s += 10) {
    const p = land.road.at(s);
    if (p.y - land.hills(p.x, p.z) > 13 && bridgeAt(p, (x, z) => land.hills(x, z), (x, z) => land.supportHeight(x, z))) bridgeS = s;
  }
  expect(bridgeS).toBeGreaterThan(0);
  const mountain = built.buildChunk(72);
  expect(mountain.getObjectByName("mountain cuttings")).toBeUndefined();
  const valley = built.buildChunk(Math.floor(bridgeS / 100));
  expect(valley.getObjectByName("bridge deck")).toBeTruthy();
  expect((valley.getObjectByName("bridge piers") as THREE.InstancedMesh).count).toBeGreaterThan(0);
  expect(valley.getObjectByName("steel barrier")).toBeTruthy();
  world.dispose();
}, 60_000);
