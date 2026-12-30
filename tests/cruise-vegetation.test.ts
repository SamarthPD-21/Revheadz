import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { InstancedMesh, Matrix4, MeshStandardMaterial, ShaderLib, Texture, TextureLoader, Vector3, type WebGLRenderer } from "three";
import { RANGES, World } from "../components/cruise/world";
import { WATER_Y } from "../lib/cruise/road";
import { Landscape, RoadDistance } from "../lib/cruise/terrain";
import { SCENERY_CELL, SCENERY_LOOKAHEAD } from "../lib/cruise/streaming";
import { sceneryLod } from "../components/cruise/impostors";
import { packPlantBatches, selectPlantBatches } from "../lib/cruise/plantBatches";
import type { SlabCell } from "../lib/cruise/plantSlab";

describe("Cruise vegetation", () => {
  let world: World;
  let land: Landscape;
  let x: number;
  let z: number;
  const mesh = (name: string) => world.group.children.find((m) => m.name === name) as InstancedMesh;
  const batches = (name: string) => world.group.children.filter((m) => m.name === name) as InstancedMesh[];
  const planted = (name: string) => batches(name).reduce((n, m) => n + m.count, 0);

  beforeAll(() => {
    const context = new Proxy({ createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }) }, {
      get: (target, key) => key in target ? target[key as keyof typeof target] : () => {},
    });
    vi.stubGlobal("document", { createElement: () => ({ width: 0, height: 0, getContext: () => context }) });
    vi.spyOn(TextureLoader.prototype, "load").mockImplementation(() => new Texture());
    land = new Landscape(21);
    const p = land.road.at(1500);
    x = p.x;
    z = p.z;
    world = new World(land, 1);
    world.warmUp(x, z, 1500);
  }, 60_000);

  afterAll(() => {
    world?.dispose();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("keeps tapered blades within the tuft budget and clear of water and road decks", () => {
    const { geometry, count } = mesh("grass");
    const position = geometry.getAttribute("position");
    expect(position.count).toBe(55);
    expect(geometry.index?.count).toBe(99);
    expect(geometry.drawRange.count).toBe(63);
    for (let i = 0; i < position.count; i++) {
      expect(Math.hypot(position.getX(i), position.getZ(i))).toBeLessThan(0.4);
      expect(position.getY(i)).toBeLessThan(0.5);
    }
    const road = new RoadDistance(land.road);
    road.prepare(x - 120, z - 120, x + 120, z + 120, 30);
    const matrix = new Matrix4();
    expect(count).toBeGreaterThan(0);
    let roadside = 0;
    for (let i = 0; i < count; i++) {
      mesh("grass").getMatrixAt(i, matrix);
      const [px, py, pz] = matrix.elements.slice(12);
      expect(py).toBeGreaterThan(WATER_Y);
      const offset = road.terrainQuery(px, pz)[0] - road.halfWidth;
      expect(offset).toBeGreaterThan(0.6);
      if (offset < 8) roadside++;
    }
    expect(roadside).toBeGreaterThan(20);
  }, 60_000);

  it("shares live seasons and fades the wind with the blades", () => {
    const material = mesh("grass").material as MeshStandardMaterial;
    const shader = { ...ShaderLib.standard, uniforms: {} as Record<string, { value: unknown }> };
    material.onBeforeCompile(shader as Parameters<typeof material.onBeforeCompile>[0], {} as WebGLRenderer);
    expect(shader.vertexShader).toContain("transformed *= fadeTuft");
    expect(shader.vertexShader).toContain("uWind * fadeTuft");
    expect(shader.fragmentShader).toContain("normal *= faceDirection");
    expect(shader.uniforms.uMeadowReach.value).toBe(66);
    for (const season of ["spring", "autumn", "winter", "summer"] as const) {
      world.setSeason(season);
      expect(shader.uniforms.uSeason.value).toBe(["spring", "summer", "autumn", "winter"].indexOf(season));
    }
  });

  it("fills forest patches with thousands of trees within a modest triangle budget", () => {
    expect(["pine", "broad", "pine distant", "broad distant"].reduce((n, name) => n + planted(name), 0)).toBeGreaterThan(2500);
    const plants = world.group.children.filter((m): m is InstancedMesh => m instanceof InstancedMesh);
    const triangles = plants.reduce((n, m) => n + m.count * Math.min(m.geometry.drawRange.count, m.geometry.index?.count ?? m.geometry.getAttribute("position").count) / 3, 0);
    // The new country bend crosses a denser part of this seeded forest.
    expect(triangles).toBeLessThan(280000);
    for (const name of ["pine distant", "broad distant", "bush distant", "rock distant"]) {
      const m = mesh(name);
      expect(m.geometry.index!.count).toBe(6);
      expect((m.material as MeshStandardMaterial).map).toBeTruthy();
      expect((m.material as MeshStandardMaterial).normalMap).toBeTruthy();
      expect((m.material as MeshStandardMaterial).alphaTest).toBeGreaterThan(0);
      expect(m.castShadow).toBe(false);
    }
  });

  it("keeps meadow detail local and uses solid trees only near the camera", () => {
    const matrix = new Matrix4();
    for (const name of ["grass", "flower", "pine", "broad", "bush", "rock", "pine distant", "broad distant", "bush distant", "rock distant"]) {
      if (name !== "bush" && name !== "rock") expect(planted(name)).toBeGreaterThan(0);
      for (const m of batches(name)) for (let i = 0; i < m.count; i++) {
        m.getMatrixAt(i, matrix);
        const distance = Math.hypot(matrix.elements[12] - x, matrix.elements[14] - z);
        const padding = SCENERY_LOOKAHEAD + SCENERY_CELL * Math.SQRT2;
        if (name === "grass" || name === "flower") expect(distance).toBeLessThan(66 + padding);
        else if (!name.endsWith(" distant")) expect(distance).toBeLessThan(sceneryLod(true)[1] + padding);
      }
    }
    expect(mesh("grass").count).toBeLessThan(5000);
  });

  it("cuts out and fades close foliage while keeping the trunk fade and distant LOD", () => {
    for (const kind of ["pine", "broad", "bush"]) {
      const { geometry, material } = mesh(kind);
      const tree = material as MeshStandardMaterial;
      const shader = { ...ShaderLib.standard, uniforms: {} };
      tree.onBeforeCompile(shader as Parameters<typeof tree.onBeforeCompile>[0], {} as WebGLRenderer);
      expect(tree.alphaTest).toBeGreaterThan(0);
      expect(tree.transparent).toBe(false);
      expect(shader.fragmentShader).toMatch(/if \(vFoliage > 0\.5\) \{\s*nearVisibility = min\(nearVisibility, smoothstep\(1\.5, 4\.0, distance\(cameraPosition, vFadeWorld\)\)\);/);
      expect(shader.fragmentShader).toContain("armVisibility = smoothstep(1.25, 2.35, corridor)");
      expect(shader.fragmentShader).toContain("if (nearFade <= 0.01) discard");
      expect(shader.fragmentShader).toMatch(/fract\(.*gl_FragCoord/);
      expect(shader.fragmentShader).toContain("cameraDither > nearFade");
      expect(shader.fragmentShader).not.toContain("fadeDoor");
      expect(shader.fragmentShader).not.toContain("diffuseColor.a *=");

      const foliage = geometry.getAttribute("foliage");
      for (const [variant, name] of ["uv", "uvOther"].entries()) {
        const uv = geometry.getAttribute(name);
        const start = 0.5 + variant * 0.25;
        for (let i = 0; i < foliage.count; i++) {
          if (!foliage.getX(i)) continue;
          expect(uv.getX(i)).toBeGreaterThanOrEqual(start + 4 / 512);
          expect(uv.getX(i)).toBeLessThanOrEqual(start + 0.25 - 4 / 512);
        }
      }

      const card = mesh(`${kind} distant`).material as MeshStandardMaterial;
      const cardShader = { ...ShaderLib.standard, uniforms: {} };
      card.onBeforeCompile(cardShader as Parameters<typeof card.onBeforeCompile>[0], {} as WebGLRenderer);
      expect(cardShader.vertexShader).toContain("vSceneryDistance = distance(cameraPosition.xz, instanceMatrix[3].xz)");
      expect(cardShader.vertexShader).toContain("if (vSceneryDistance < sceneryEnd - 12.0)");
      expect(cardShader.fragmentShader).toContain("sceneryAlpha");
      expect(cardShader.fragmentShader).toContain("#include <alphatest_fragment>");
    }
  });

  it("keeps culling bounds around the planted instances, including wind", () => {
    const matrix = new Matrix4();
    const point = new Vector3();
    for (const child of world.group.children) {
      if (!(child instanceof InstancedMesh) || !child.name) continue;
      expect(child.frustumCulled).toBe(true);
      expect(child.boundingSphere).toBeTruthy();
      for (let i = 0; i < child.count; i++) {
        child.getMatrixAt(i, matrix);
        point.setFromMatrixPosition(matrix);
        expect(child.boundingSphere!.containsPoint(point)).toBe(true);
      }
    }
  });

  it("sways wood with its leaves, fluttering only the leaves, in one world-wide direction", () => {
    for (const name of ["pine", "broad", "bush"]) {
      const material = mesh(name).material as MeshStandardMaterial;
      const shader = { ...ShaderLib.standard, uniforms: {} };
      material.onBeforeCompile(shader as Parameters<MeshStandardMaterial["onBeforeCompile"]>[0], {} as WebGLRenderer);
      expect(shader.vertexShader).toContain("0.030 * foliage, uFoliageQuality)");
      expect(shader.vertexShader).not.toContain("windOffset *= foliage");
      expect(shader.vertexShader).toContain("transformed += foliageToLocal(windOffset, instanceMatrix[0].xyz, instanceMatrix[2].xyz);");
    }
  });

  it("draws only the nearby tree prefix into shadows and restores the visible count", () => {
    const matrix = new Matrix4();
    for (const name of ["pine", "broad"]) {
      const m = mesh(name);
      const count = m.count;
      const shadowCount = m.userData.shadowCount;
      expect(m.customDepthMaterial).toBeTruthy();
      const depthShader = { ...ShaderLib.depth, uniforms: {} };
      (m.customDepthMaterial as MeshStandardMaterial).onBeforeCompile(depthShader as Parameters<MeshStandardMaterial["onBeforeCompile"]>[0], {} as WebGLRenderer);
      // in the shadow pass the camera is the sun, so a camera-to-car cut-away would punch holes in the shadows
      expect(depthShader.fragmentShader).not.toContain("nearFade");
      expect(depthShader.fragmentShader).not.toContain("uFadeTarget");
      // the shadow pass gets wind and variety, but no normal/lighting outputs
      expect(depthShader.vertexShader).toContain("foliageWindOffset(transformed");
      expect(depthShader.vertexShader).not.toMatch(/\bobjectNormal\b/);
      expect(shadowCount).toBeLessThanOrEqual(count);
      for (let i = 0; i < count; i++) {
        m.getMatrixAt(i, matrix);
        const distance = Math.hypot(matrix.elements[12] - x, matrix.elements[14] - z);
        if (distance <= 40 + SCENERY_LOOKAHEAD) expect(i).toBeLessThan(shadowCount);
        if (i < shadowCount) expect(distance).toBeLessThan(40 + SCENERY_LOOKAHEAD + SCENERY_CELL * Math.SQRT2);
      }
      (m.onBeforeShadow as () => void)();
      expect(m.count).toBe(shadowCount);
      (m.onAfterShadow as () => void)();
      expect(m.count).toBe(count);
    }
  });

  it("splits distant trees into culling batches sharing a material", () => {
    for (const name of ["pine distant", "broad distant"]) {
      const parts = batches(name);
      expect(parts.length).toBe(8);
      expect(new Set(parts.map((m) => m.material)).size).toBe(1);
      expect(parts.filter((m) => m.count).length).toBeGreaterThan(2);
    }
    for (const name of ["bush distant", "rock distant"]) expect(batches(name).length).toBe(1);
  });

  it("draws exactly the distant plants one global packing would, on every preset and driving back", () => {
    type Inner = {
      tiles: Map<string, { ix: number; iz: number; ready: Record<string, SlabCell[]> }>;
      camTile: { x: number; z: number };
      plantCentre: { x: number; y: number };
    };
    const caps = { pine: 18000, broad: 18000, bush: 12000, rock: 12000 };
    const land = new Landscape(21);
    land.road.ensure(2500);
    const other = new World(land, 1);
    const inner = other as unknown as Inner;
    for (const range of [RANGES.near, RANGES.medium, RANGES.far, RANGES.extreme]) {
      other.setRange(range);
      for (const s of [1500, 1900, 1500]) {
        const p = land.road.at(s);
        other.warmUp(p.x, p.z, s);
        const [start, end] = sceneryLod(range.ring > 3);
        for (const [kind, cap] of Object.entries(caps)) {
          const chosen = selectPlantBatches<SlabCell>({
            tiles: [...inner.tiles.values()].map((t) => ({ ix: t.ix, iz: t.iz, ready: t.ready[kind] })),
            camTile: inner.camTile, centre: inner.plantCentre, tileSize: 160, ringLimit: range.ring + 0.5,
            meadow: false, distant: true, start, end, density: range.density, reach: (range.ring - 0.5) * 160, grassReach: 60,
          });
          const { takes, used } = packPlantBatches(chosen, cap, false);
          const want: string[] = [];
          takes.forEach((take, b) => {
            const { mats, cols } = chosen[b].src;
            for (let i = 0; i < take; i++) want.push(`${mats.subarray(i * 16, i * 16 + 16).join()} ${cols.subarray(i * 3, i * 3 + 3).join()}`);
          });
          const got: string[] = [];
          for (const m of other.group.children) {
            if (!(m instanceof InstancedMesh) || m.name !== `${kind} distant`) continue;
            const mats = m.instanceMatrix.array as Float32Array, cols = m.instanceColor!.array as Float32Array;
            for (let i = 0; i < m.count; i++) got.push(`${mats.subarray(i * 16, i * 16 + 16).join()} ${cols.subarray(i * 3, i * 3 + 3).join()}`);
          }
          expect(got.length, `${kind} at ${s}, ring ${range.ring}`).toBe(used);
          expect(got.sort()).toEqual(want.sort());
        }
      }
    }
    other.dispose();
  }, 60_000);

  it("gives each close tree and its distant card the identical transform", () => {
    const matrix = new Matrix4();
    for (const kind of ["pine", "broad"]) {
      const cards = new Set<string>();
      for (const m of batches(`${kind} distant`)) for (let i = 0; i < m.count; i++) {
        m.getMatrixAt(i, matrix);
        cards.add(matrix.elements.join());
      }
      const near = mesh(kind);
      let matched = 0;
      for (let i = 0; i < near.count; i++) {
        near.getMatrixAt(i, matrix);
        if (cards.has(matrix.elements.join())) matched++;
      }
      expect(matched).toBe(near.count);
    }
  });

  it("keeps alpha-to-coverage on near foliage materials", () => {
    for (const kind of ["pine", "broad", "bush"]) {
      const mat = mesh(kind).material as MeshStandardMaterial;
      expect(mat.alphaToCoverage).toBe(true);
      expect(mat.alphaTest).toBeGreaterThan(0);
    }
  });

  it("uploads nothing when the plants are refilled unchanged", () => {
    const versions = () => world.group.children.flatMap((m) => m instanceof InstancedMesh ? [m.instanceMatrix.version, m.instanceColor!.version] : []);
    const before = versions();
    const inner = world as unknown as { distantDirty: boolean; fillPlants(): void };
    inner.distantDirty = true;
    inner.fillPlants();
    expect(versions()).toEqual(before);
  });

  it("reduces forest and meadow work for a touch device even at the largest range", () => {
    const desktopTrees = planted("pine distant") + planted("broad distant");
    const desktopGrass = mesh("grass").count;
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    world.setRange(RANGES.extreme);
    world.warmUp(x, z, 1500);
    expect(planted("pine distant") + planted("broad distant")).toBeLessThan(desktopTrees * 0.6);
    expect(mesh("grass").count).toBeLessThan(desktopGrass * 0.6);
    const matrix = new Matrix4();
    for (const name of ["pine", "broad"]) {
      const m = mesh(name);
      for (let i = 0; i < m.count; i++) {
        m.getMatrixAt(i, matrix);
        expect(Math.hypot(matrix.elements[12] - x, matrix.elements[14] - z)).toBeLessThan(sceneryLod(false)[1] + SCENERY_LOOKAHEAD + SCENERY_CELL * Math.SQRT2);
      }
    }
  });
});
