import { BEAM_ANGLE, beamTransmission, type Beam } from "../../lib/cruise/headlights";
import * as THREE from "three";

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
