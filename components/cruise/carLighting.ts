import { BEAM_ANGLE, beamTransmission, type Beam } from "../../lib/cruise/headlights";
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

/** Bake the angular profile once for each beam setting. */
export function headlampProjection(beam: Beam): THREE.DataTexture {
  const width = 128, height = 512;
  const data = new Uint16Array(width * height * 4);
  const opaque = THREE.DataUtils.toHalfFloat(1);
  const extent = Math.tan(BEAM_ANGLE);
  for (let y = 0; y < height; y++) {
    const up = ((y + 0.5) * 2 / height - 1) * extent;
    for (let x = 0; x < width; x++) {
      const right = ((x + 0.5) * 2 / width - 1) * extent;
      const value = THREE.DataUtils.toHalfFloat(beamTransmission(beam, right, up));
      const i = (y * width + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = value;
      data[i + 3] = opaque;
    }
  }
  const texture = new THREE.DataTexture(data, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}
