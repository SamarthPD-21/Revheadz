/**
 * The ground meshes share one material but are packed differently (tiles, road banks, the far
 * ground), and a renderer doesn't send a shared material's uniforms again between meshes. So each
 * geometry carries its own decode, as attributes that hold one value for the whole draw.
 */

import * as THREE from "three";
import type { DecodeUniform } from "../../lib/cruise/meshPacking";

function write(geo: THREE.BufferGeometry, name: string, value: readonly number[]) {
  let attr = geo.getAttribute(name) as THREE.InstancedBufferAttribute | undefined;
  if (!attr) geo.setAttribute(name, (attr = new THREE.InstancedBufferAttribute(new Float32Array(3), 3)));
  attr.setXYZ(0, value[0], value[1], value[2]);
  attr.needsUpdate = true;
}

const PLAIN: DecodeUniform = { scale: [1, 1, 1], offset: [0, 0, 0] };

/** Call whenever a ground geometry's positions have been (re)packed. */
export function carryDecode(geo: THREE.BufferGeometry): void {
  const decode = (geo.userData.meshDecode as DecodeUniform | undefined) ?? PLAIN;
  write(geo, "decodeScale", decode.scale);
  write(geo, "decodeOffset", decode.offset);
}
