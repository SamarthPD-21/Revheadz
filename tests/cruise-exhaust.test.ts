import { describe, expect, it } from "vitest";
import { Mesh, PointLight, Vector3 } from "three";
import { ExhaustFlames, flamePop, flameStretch } from "../components/cruise/effects";
import calibration from "../lib/cruise/exhaust-outlets.json";
import { MODELS } from "../lib/cruise/models";

describe("Cruise exhaust outlets", () => {
  it("places at least one sized outlet on every authored model", () => {
    expect(Object.keys(calibration).sort()).toEqual(Object.keys(MODELS).sort());
    for (const [id, outlets] of Object.entries(calibration)) {
      expect(outlets.length, id).toBeGreaterThan(0);
      for (const outlet of outlets) {
        expect(outlet.position, id).toHaveLength(3);
        expect(outlet.position.every(Number.isFinite), id).toBe(true);
        expect(outlet.radius, id).toBeGreaterThan(0);
        if ("direction" in outlet) {
          expect(new Vector3().fromArray(outlet.direction).length(), id).toBeCloseTo(1, 1);
        }
      }
    }
  });

  it("uses one shared light and lights it only while a pop is active", () => {
    const position = new Vector3(1, 2, 3);
    const direction = new Vector3(-1, 1, 0).normalize();
    const effect = new ExhaustFlames([
      { position, direction, radius: 0.035 },
      { position: new Vector3(1, 2, 3.2), direction, radius: 0.035 },
    ]);
    const lights = effect.group.children.filter((child): child is PointLight => child instanceof PointLight);
    const meshes = effect.group.children.filter((child): child is Mesh => child instanceof Mesh);
    expect(lights).toHaveLength(1);
    expect(meshes.length).toBeGreaterThan(0);
    expect(lights[0].intensity).toBe(0);

    effect.burst("bang");
    effect.update(1 / 60, 0, 20);
    expect(meshes.some((mesh) => mesh.visible)).toBe(true);
    expect(lights[0].intensity).toBeGreaterThan(0);

    effect.update(1, 1, 20);
    expect(meshes.every((mesh) => !mesh.visible)).toBe(true);
    expect(lights[0].intensity).toBe(0);
    expect(effect.group.children.filter((child): child is PointLight => child instanceof PointLight)).toHaveLength(1);
    effect.dispose();
  });

  it("seeds per-pop shape and stretches with speed", () => {
    let n = 0;
    const rand = () => {
      n = (n + 0.137) % 1;
      return n;
    };
    const a = flamePop("pop", rand);
    const b = flamePop("bang", rand);
    expect(a.seed).not.toBe(b.seed);
    expect(a.size).toBeGreaterThan(0);
    expect(a.decay).toBeGreaterThan(0);
    expect(b.heat).toBeGreaterThan(a.heat * 0.8);
    expect(flameStretch(0)).toBe(0);
    expect(flameStretch(30)).toBeGreaterThan(flameStretch(5));
    expect(flameStretch(999)).toBeLessThanOrEqual(2.2);
  });
});
