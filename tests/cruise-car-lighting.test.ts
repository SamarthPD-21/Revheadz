import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { rearRoadLight } from "../components/cruise/carLighting";
import { CarReflections } from "../components/cruise/carEnvironment";

describe("car lighting in the world", () => {
  it("follows the scene environment even for transparent glass", () => {
    const glass = new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.2, envMap: new THREE.Texture() });
    const root = new THREE.Group();
    root.add(new THREE.Mesh(new THREE.BoxGeometry(), glass));
    const reflections = new CarReflections();
    reflections.attach(root, new THREE.Texture());
    reflections.setDaylight(0);
    expect(glass.envMap).toBeNull();
    expect(glass.envMapIntensity).toBe(1);
  });

  it("casts a soft red rear beam that follows the brake lens without a shadow pass", () => {
    const body = new THREE.Group();
    const tail = new THREE.MeshStandardMaterial({ emissiveIntensity: 0.05 });
    const light = rearRoadLight(body, tail, new THREE.Vector3(0, 0.5, 0));
    expect(light.intensity).toBe(0);
    tail.emissiveIntensity = 1.75;
    const running = light.intensity;
    tail.emissiveIntensity += 3.2;
    expect(light.intensity).toBeGreaterThan(running * 2);
    expect(light.penumbra).toBe(1);
    expect(light.castShadow).toBe(false);
    body.position.set(10, 2, 5);
    body.rotation.y = Math.PI / 2;
    body.updateMatrixWorld(true);
    const origin = light.getWorldPosition(new THREE.Vector3());
    const target = light.target.getWorldPosition(new THREE.Vector3());
    expect(target.y).toBeLessThan(origin.y);
    expect(target.z).toBeGreaterThan(origin.z);
  });
});
