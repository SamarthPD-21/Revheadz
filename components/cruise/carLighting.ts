import * as THREE from "three";

/** One broad rear beam shares the lens brightness, so braking lights the road too. */
export function rearRoadLight(body: THREE.Group, tail: THREE.MeshStandardMaterial, position: THREE.Vector3): THREE.SpotLight {
  const light = new THREE.SpotLight(0xff1608, 0, 7, 1.05, 1, 2);
  light.position.copy(position);
  light.target.position.copy(position).add(new THREE.Vector3(-3, -position.y, 0));
  light.castShadow = false;
  // Three reads intensity while gathering lights, before any mesh render callbacks.
  Object.defineProperty(light, "intensity", {
    get: () => Math.max(0, tail.emissiveIntensity - 0.1) * 3,
    configurable: true,
  });
  body.add(light, light.target);
  return light;
}
