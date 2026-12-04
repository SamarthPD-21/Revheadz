import { describe, expect, it } from "vitest";
import { Mesh, PointLight, Vector3 } from "three";
import { ExhaustFlames } from "../components/cruise/effects";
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

  it("aims each jet and its moving light outward from its own outlet", () => {
    const position = new Vector3(1, 2, 3);
    const direction = new Vector3(-1, 1, 0).normalize();
    const effect = new ExhaustFlames([{ position, direction, radius: 0.035 }]);
    const jet = effect.group.children.find((child) => child instanceof Mesh)!;
    const light = effect.group.children.find((child) => child instanceof PointLight)!;
    expect(jet.position.equals(position)).toBe(true);
    expect(new Vector3(0, 1, 0).applyQuaternion(jet.quaternion).dot(direction)).toBeCloseTo(1);
    expect(light.position.clone().sub(position).normalize().dot(direction)).toBeCloseTo(1);
    effect.burst("bang");
    effect.update(1 / 60, 0);
    expect(jet.visible).toBe(true);
    expect(light.intensity).toBeGreaterThan(0);
    effect.update(1, 1);
    expect(jet.visible).toBe(false);
    expect(light.intensity).toBe(0);
    effect.dispose();
  });
});
