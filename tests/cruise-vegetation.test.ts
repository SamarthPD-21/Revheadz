import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { InstancedMesh, Matrix4, MeshStandardMaterial, ShaderLib, Texture, TextureLoader, Vector3, type WebGLRenderer } from "three";
import { RANGES, World } from "../components/cruise/world";
import { Landscape } from "../lib/cruise/terrain";
import { SCENERY_CELL, SCENERY_LOOKAHEAD } from "../lib/cruise/streaming";
import { sceneryLod } from "../components/cruise/impostors";

describe("Cruise vegetation", () => {
  let world: World;
  let x: number;
  let z: number;
  const mesh = (name: string) => world.group.children.find((m) => m.name === name) as InstancedMesh;

  beforeAll(() => {
    const context = new Proxy({ createLinearGradient: () => ({ addColorStop() {} }), createRadialGradient: () => ({ addColorStop() {} }) }, {
      get: (target, key) => key in target ? target[key as keyof typeof target] : () => {},
    });
    vi.stubGlobal("document", { createElement: () => ({ width: 0, height: 0, getContext: () => context }) });
    vi.spyOn(TextureLoader.prototype, "load").mockImplementation(() => new Texture());
    const land = new Landscape(21);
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

  it("fills forest patches with thousands of trees within a modest triangle budget", () => {
    const trees = [mesh("pine"), mesh("broad"), mesh("pine distant"), mesh("broad distant")];
    expect(trees.reduce((n, m) => n + m.count, 0)).toBeGreaterThan(2500);
    const plants = world.group.children.filter((m): m is InstancedMesh => m instanceof InstancedMesh);
    const triangles = plants.reduce((n, m) => n + m.count * (m.geometry.index?.count ?? m.geometry.getAttribute("position").count) / 3, 0);
    // The new country bend crosses a denser part of this seeded forest.
    expect(triangles).toBeLessThan(210000);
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
      const m = mesh(name);
      if (name !== "bush" && name !== "rock") expect(m.count).toBeGreaterThan(0);
      for (let i = 0; i < m.count; i++) {
        m.getMatrixAt(i, matrix);
        const distance = Math.hypot(matrix.elements[12] - x, matrix.elements[14] - z);
        const padding = SCENERY_LOOKAHEAD + SCENERY_CELL * Math.SQRT2;
        if (name === "grass" || name === "flower") expect(distance).toBeLessThan(60 + padding);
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
      expect(shader.fragmentShader).toMatch(/#include <alphatest_fragment>[\s\S]*if \(vFoliage > 0\.5\) \{\s*nearVisibility = min\(nearVisibility, smoothstep\(1\.5, 4\.0, vViewPosition\.z\)\);/);
      expect(shader.fragmentShader).toContain("armVisibility = smoothstep(1.25, 2.35, corridor)");
      expect(shader.fragmentShader).toContain("if (min(nearVisibility, armVisibility) <= fadeDoor) discard");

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

  it("draws only the nearby tree prefix into shadows and restores the visible count", () => {
    const matrix = new Matrix4();
    for (const name of ["pine", "broad"]) {
      const m = mesh(name);
      const count = m.count;
      const shadowCount = m.userData.shadowCount;
      expect(m.customDepthMaterial).toBeTruthy();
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

  it("reduces forest and meadow work for a touch device even at the largest range", () => {
    const desktopTrees = mesh("pine distant").count + mesh("broad distant").count;
    const desktopGrass = mesh("grass").count;
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    world.setRange(RANGES.extreme);
    world.warmUp(x, z, 1500);
    expect(mesh("pine distant").count + mesh("broad distant").count).toBeLessThan(desktopTrees * 0.6);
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
