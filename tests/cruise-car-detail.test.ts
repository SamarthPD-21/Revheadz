import { describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { fitBrakes } from "../components/cruise/carBrakes";
import { CarLod, simplifyGeometry } from "../components/cruise/carLod";
import { mountWheel, type CarModel } from "../components/cruise/carModel";
import { CAR_COVER_UNIFORM, CAR_DETAIL_UNIFORM, dressCar, surfaceOf } from "../components/cruise/carSurfaces";
import {
  CAR_DETAIL,
  classifySurface,
  createCover,
  projectedPixels,
  selectLevel,
  stepCover,
} from "../lib/cruise/carDetail";

const mat = (name: string, extra: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ name, ...extra });

/** A car with one plain wheel: a hollow tyre with nothing inside it, a fine body, a lamp and a cabin. */
function testCar(glass?: THREE.Material): CarModel {
  const root = new THREE.Group();
  const body = new THREE.Group();
  root.add(body);
  const head = mat("head");
  const tail = mat("tail");
  body.add(new THREE.Mesh(new THREE.SphereGeometry(0.9, 256, 192), mat("paint")));
  body.add(new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.05), head));
  body.add(new THREE.Mesh(new THREE.BoxGeometry(1, 0.5, 1), mat("seat_interior")));
  if (glass) body.add(new THREE.Mesh(new THREE.PlaneGeometry(1, 1), glass));
  const rotor = new THREE.Group();
  rotor.position.set(1, 0.34, 0.8);
  rotor.add(new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.2, 48, 1, true).rotateX(Math.PI / 2), mat("tyre_rubber")));
  const wheel = mountWheel(root, rotor, 0.34, true);
  return {
    root, body, wheels: [wheel], head, tail, headlights: [new THREE.Vector3(2, 0.6, 0)], exhausts: [],
    length: 4.5, width: 1.8, wheelbaseMid: 0.34, dispose() {},
  };
}

describe("car surfaces", () => {
  it("sorts materials by what names them and how they are made", () => {
    expect(classifySurface({ name: "CarPaint", map: true })).toBe("paint");
    expect(classifySurface({ name: "WindowGlass" })).toBe("glass");
    expect(classifySurface({ name: "tint", transparent: true, opacity: 0.3 })).toBe("glass");
    expect(classifySurface({ name: "rim_alloy" })).toBe("metal");
    expect(classifySurface({ name: "tyre_rubber" })).toBe("rubber");
    expect(classifySurface({ name: "brake_disc" })).toBe("brake");
    expect(classifySurface({ name: "seat_leather" })).toBe("interior");
    expect(classifySurface({ name: "headlight_lens" })).toBe("lens");
    expect(classifySurface({ name: "BrakeLight" })).toBe("lens");
    expect(classifySurface({ name: "brake_light" })).toBe("lens");
    expect(classifySurface({ name: "Material.001" })).toBe("plain");
  });

  it("leaves a baked atlas alone whatever its mesh is called", () => {
    expect(classifySurface({ name: "Material.001", mesh: "tyre", map: true })).toBe("atlas");
    expect(classifySurface({ name: "body", map: true })).toBe("atlas");
    expect(surfaceOf(mat("body", { userData: { carPaint: false } }))).toBe("atlas");
    const map = new THREE.Texture();
    const normalMap = new THREE.Texture();
    const car = testCar();
    const atlas = mat("shell", { map, normalMap });
    car.body.add(new THREE.Mesh(new THREE.BoxGeometry(), atlas));
    dressCar(car);
    expect(atlas.map).toBe(map);
    expect(atlas.normalMap).toBe(normalMap);
    expect(atlas.customProgramCacheKey()).toContain("car-plain");
  });
});

describe("level of detail", () => {
  it("measures the drawn size from distance, view angle and screen height", () => {
    expect(projectedPixels(4, 10, 90, 1000)).toBeCloseTo(200);
    expect(projectedPixels(4, 20, 90, 1000)).toBeCloseTo(100);
  });

  it("holds its level until well past a threshold", () => {
    const at = CAR_DETAIL.medium.thresholds;
    expect(selectLevel(0, 200, at)).toBe(0);
    expect(selectLevel(0, 180, at)).toBe(1);
    expect(selectLevel(1, 240, at)).toBe(1);
    expect(selectLevel(1, 260, at)).toBe(0);
    expect(selectLevel(0, 10, at)).toBe(2);
    expect(selectLevel(2, 10, CAR_DETAIL.low.thresholds)).toBe(1);
  });

  it("covers every pixel through a change, fading small hardware before the geometry", () => {
    const cover = createCover();
    const at = CAR_DETAIL.medium.thresholds;
    stepCover(cover, 100, 0.15, at);
    expect(cover.detail).toBeCloseTo(0.5);
    expect(cover.full).toBe(1);
    stepCover(cover, 20, 0.15, at);
    // the first change finishes before the next starts
    expect(cover).toMatchObject({ level: 1, detail: 0, full: 1 });
    stepCover(cover, 20, 0.15, at);
    expect(cover.full).toBeCloseTo(0.5);
    stepCover(cover, 20, 1, at);
    expect(cover).toMatchObject({ level: 2, detail: 0, full: 0 });
  });

  it("builds a lighter geometry of the same outline, or none", () => {
    const sphere = new THREE.SphereGeometry(1, 96, 64);
    const lighter = simplifyGeometry(sphere, 0.12)!;
    expect(lighter.getIndex()!.count).toBeLessThan(sphere.getIndex()!.count * 0.5);
    lighter.computeBoundingBox();
    expect(lighter.boundingBox!.max.x).toBeCloseTo(1, 0);
    expect(lighter.getAttribute("uv").count).toBe(lighter.getAttribute("position").count);
    // a box has nothing to give up
    expect(simplifyGeometry(new THREE.BoxGeometry(), 0.04)).toBeNull();
  });

  it("never joins corners across a texture or colour seam", () => {
    // two sheets that meet along a seam, mapped to opposite ends of the atlas or painted apart
    const sheet = (x: number, u: number, shade: number) => {
      const g = new THREE.PlaneGeometry(1, 1, 32, 32).translate(x, 0, 0);
      const uv = g.getAttribute("uv");
      for (let i = 0; i < uv.count; i++) uv.setXY(i, u + uv.getX(i) * 0.2, uv.getY(i));
      g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(uv.count * 3).fill(shade), 3));
      return g;
    };
    for (const seam of ["uv", "color"]) {
      const far = sheet(0.55, seam === "uv" ? 0.8 : 0, seam === "color" ? 1 : 0);
      const source = mergeGeometries([sheet(-0.45, 0, 0), far])!;
      const lighter = simplifyGeometry(source, 0.3)!;
      const values = lighter.getAttribute(seam);
      const index = lighter.getIndex()!;
      expect(index.count).toBeLessThan(source.getIndex()!.count * 0.5);
      for (let i = 0; i < index.count; i += 3) {
        const sides = [0, 1, 2].map((k) => values.getX(index.getX(i + k)) > 0.5);
        expect(new Set(sides).size).toBe(1);
      }
    }
  });

  it("never hides a geometry that a lamp shares with a small part", () => {
    for (const lampFirst of [true, false]) {
      const car = testCar();
      const shared = new THREE.BoxGeometry(0.05, 0.05, 0.05);
      const pair = [new THREE.Mesh(shared, car.head), new THREE.Mesh(shared, mat("clip"))];
      car.body.add(...(lampFirst ? pair : [...pair].reverse()));
      const lod = new CarLod(car);
      for (const mesh of pair) expect(lod.detail).not.toContain(mesh);
    }
  });

  it("changes a car over to the light geometry and keeps its lamps", () => {
    const car = testCar();
    const lamp = car.body.children[1] as THREE.Mesh;
    const cabin = car.body.children[2] as THREE.Mesh;
    const lod = new CarLod(car);
    expect(lod.detail).toContain(cabin);
    expect(lod.detail).not.toContain(lamp);
    expect(lod.full).not.toContain(lamp);
    expect(lod.simple.length).toBeGreaterThan(0);
    lod.update(10, 1, CAR_DETAIL.medium);
    lod.update(10, 1, CAR_DETAIL.medium);
    expect(lamp.visible).toBe(true);
    expect(cabin.visible).toBe(false);
    expect(lod.full.every((m) => !m.visible)).toBe(true);
    expect(lod.simple.every((m) => m.visible)).toBe(true);
    expect(CAR_COVER_UNIFORM.value.toArray()).toEqual([0, 0]);
    lod.update(2000, 1, CAR_DETAIL.medium);
    expect(lod.full.every((m) => m.visible)).toBe(true);
    expect(lod.simple.every((m) => !m.visible)).toBe(true);
    expect(CAR_DETAIL_UNIFORM.value.y).toBe(CAR_DETAIL.medium.wheels);
  });

  it("keeps a cabin that glass shows until the far level", () => {
    const car = testCar(mat("glass", { transparent: true, opacity: 0.3 }));
    const cabin = car.body.children[2];
    expect(new CarLod(car).detail).not.toContain(cabin);
  });

  it("frees only the copies it made", () => {
    const car = testCar();
    const lod = new CarLod(car);
    const own = vi.fn();
    car.root.traverse((o) => {
      if (o instanceof THREE.Mesh && !lod.simple.includes(o)) o.geometry.addEventListener("dispose", own);
    });
    const made = vi.fn();
    lod.simple.forEach((m) => m.geometry.addEventListener("dispose", made));
    const copies = lod.simple.length;
    lod.dispose();
    expect(made).toHaveBeenCalledTimes(copies);
    expect(own).not.toHaveBeenCalled();
    expect(lod.simple.every((m) => m.parent === null)).toBe(true);
  });
});

describe("added brakes", () => {
  it("turns the disc with the wheel and holds the caliper on the hub", () => {
    const car = testCar();
    const [wheel] = car.wheels;
    expect(fitBrakes(car)).toEqual({ discs: 1, calipers: 1 });
    const disc = wheel.rotor.getObjectByName("brake_disc")!;
    const caliper = wheel.node.getObjectByName("brake_caliper")!;
    expect(disc.parent).toBe(wheel.rotor);
    expect(caliper.parent).toBe(wheel.node);
    const before = caliper.getWorldPosition(new THREE.Vector3());
    wheel.rotor.rotation.z = 1.3;
    car.root.updateMatrixWorld(true);
    expect(caliper.getWorldPosition(new THREE.Vector3()).distanceTo(before)).toBeCloseTo(0);
    expect(fitBrakes(car)).toEqual({ discs: 0, calipers: 0 });
  });

  it("adds no second caliper to a wheel that carries its own", () => {
    const car = testCar();
    const [wheel] = car.wheels;
    const own = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.08, 0.02), mat("Caliper"));
    own.position.set(wheel.r * 0.5, 0, wheel.node.position.z > 0.01 ? -0.08 : 0.08);
    wheel.rotor.add(own);
    // a caliper is not a disc, so the wheel still gets one of those
    expect(fitBrakes(car)).toEqual({ discs: 1, calipers: 0 });
    expect(wheel.node.getObjectByName("brake_caliper")).toBeUndefined();
  });

  it("leaves a wheel with its own disc and caliper alone", () => {
    const car = testCar();
    for (const name of ["Disk", "Caliper"]) car.wheels[0].rotor.add(new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.02, 0.02), mat(name)));
    expect(fitBrakes(car)).toEqual({ discs: 0, calipers: 0 });
  });

  it("adds nothing where the wheel's own geometry is in the way", () => {
    const car = testCar();
    // a solid web across the middle of the wheel
    car.wheels[0].rotor.add(new THREE.Mesh(new THREE.CircleGeometry(0.3, 24).translate(0, 0, -0.03), mat("web")));
    expect(fitBrakes(car)).toEqual({ discs: 0, calipers: 0 });
  });
});
