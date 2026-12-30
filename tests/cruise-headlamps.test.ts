import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { fitHeadlamps, headlampMaterial } from "../components/cruise/carHeadlamps";
import { vehicles } from "../lib/vehicles";
import { carOf } from "./driveRig";

function car(lensSize: number, single = false) {
  const body = new THREE.Group();
  const head = headlampMaterial();
  for (const side of single ? [0] : [-0.7, 0.7]) {
    const lens = new THREE.Mesh(new THREE.PlaneGeometry(lensSize, lensSize), head);
    lens.rotation.y = Math.PI / 2;
    lens.position.set(4, 0.7, side);
    body.add(lens);
  }
  const markers: THREE.Vector3[] = [];
  const material = fitHeadlamps(body, head, markers, 4);
  const cores = body.getObjectByName("headlamp_projectors") as THREE.Mesh;
  return { body, head, markers, material: material!, cores };
}

describe("headlamp lenses", () => {
  it("keeps the same projector area when donor lenses are much larger", () => {
    const small = car(0.08);
    const large = car(0.5);
    expect(large.cores.userData.projectedArea).toBeGreaterThan(small.cores.userData.projectedArea * 30);
    expect(large.cores.userData.lensGain).toBeLessThan(small.cores.userData.lensGain);
    expect(large.cores.userData.projectedArea * large.cores.userData.lensGain).toBeCloseTo(small.cores.userData.projectedArea * small.cores.userData.lensGain);
    expect(large.cores.geometry.getAttribute("position").count).toBe(small.cores.geometry.getAttribute("position").count);
    expect(large.cores.userData.radius).toBe(small.cores.userData.radius);
    expect(large.markers).toHaveLength(2);
  });

  it("gives a single motorcycle lamp the same total emitting core area as a pair", () => {
    const pair = car(0.2);
    const single = car(0.2, true);
    expect(single.markers).toHaveLength(1);
    expect(single.cores.userData.radius ** 2).toBeCloseTo(pair.cores.userData.radius ** 2 * 2);
  });

  it("places the cores outside an opaque lens cover and keeps depth testing", () => {
    const body = new THREE.Group();
    const head = headlampMaterial();
    const cover = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.3, 0.3), new THREE.MeshStandardMaterial());
    cover.position.set(4, 0.7, 0.7);
    body.add(cover);
    const markers = [new THREE.Vector3(3.98, 0.7, 0.7)];
    const material = fitHeadlamps(body, head, markers, 4)!;
    expect(markers[0].x).toBeCloseTo(4.058);
    expect(material.depthTest).toBe(true);
    expect(material.depthWrite).toBe(false);
  });

  it("follows ignition changes without changing the road beam's power input", () => {
    const { head, material } = car(0.3);
    head.emissiveIntensity = 4.6;
    expect(material.uniforms.lampPower.value).toBe(4.6);
    head.emissiveIntensity = 0.05;
    expect(material.uniforms.lampPower.value).toBe(0.05);
  });

  it("measures only the lamp's material group through nested model transforms", () => {
    const body = new THREE.Group();
    const source = new THREE.Group();
    source.scale.setScalar(2);
    body.add(source);
    const head = headlampMaterial();
    const trim = new THREE.MeshStandardMaterial();
    const lens = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.2, 0.2), [head, trim, trim, trim, trim, trim]);
    lens.position.set(2, 0.35, 0.35);
    source.add(lens);
    const markers: THREE.Vector3[] = [];
    fitHeadlamps(body, head, markers, 4.1);
    const cores = body.getObjectByName("headlamp_projectors")!;
    expect(cores.userData.projectedArea).toBeCloseTo(0.16);
    expect(markers[0].x).toBeCloseTo(4.108);
    expect(markers[0].y).toBeCloseTo(0.7);
    expect(markers[0].z).toBeCloseTo(0.7);
  });

  it("does not add lights to an unlit racing body", () => {
    const body = new THREE.Group();
    const markers: THREE.Vector3[] = [];
    expect(fitHeadlamps(body, headlampMaterial(), markers, 5)).toBeNull();
    expect(body.children).toHaveLength(0);
  });

  // Parts share materials and the lamp cores have their own shader, so neither can unpack
  // compressed positions: the cores end up behind the car and the tail lamps vanish.
  it("keeps every car part's positions in real units", () => {
    const car = carOf(vehicles[0]);
    let lamps = 0;
    car.root.traverse((part) => {
      if (!(part instanceof THREE.Mesh)) return;
      expect(part.geometry.getAttribute("position").array).toBeInstanceOf(Float32Array);
      if (part.name === "headlamp_projectors") lamps++;
    });
    expect(lamps).toBe(1);
    car.dispose();
  });
});
