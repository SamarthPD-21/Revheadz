/**
 * The plant preparation of a tile build, free of the scene so it can run in a worker: a tile's plants
 * (x, y, z, yaw, scale, r, g, b each) grouped into scenery cells as ready-to-copy matrices and linear colours.
 */

import * as THREE from "three";
import { hash2 } from "./noise";
import { SCENERY_CELL } from "./streaming";
import { lin } from "./tileSample";

export interface PlantBand {
  x: number;
  z: number;
  mats: Float32Array;
  cols: Float32Array;
  fraction: number;
}

/** Works out a tile's plant matrices and colours once, so refilling the instances is just copying. */
export function *readyPlants(list: number[], seed: number): Generator<void, PlantBand[]> {
  const cells = new Map<string, number[]>();
  for (let i = 0; i < list.length; i += 8) {
    const key = `${Math.floor(list[i] / SCENERY_CELL)},${Math.floor(list[i + 2] / SCENERY_CELL)}`;
    let cell = cells.get(key);
    if (!cell) cells.set(key, cell = []);
    cell.push(i);
    if (i % 1024 === 0) yield;
  }
  const m4 = new THREE.Matrix4();
  const qn = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const p = new THREE.Vector3();
  const sc = new THREE.Vector3();
  const bands: PlantBand[] = [];
  for (const [key, cell] of cells) {
    const [x, z] = key.split(",").map(Number);
    const mats = new Float32Array(cell.length * 16);
    const cols = new Float32Array(cell.length * 3);
    for (let i = 0; i < cell.length; i++) {
      const k = cell[i];
      qn.setFromAxisAngle(up, list[k + 3]);
      p.set(list[k], list[k + 1], list[k + 2]);
      sc.setScalar(list[k + 4]);
      m4.compose(p, qn, sc).toArray(mats, i * 16);
      cols[i * 3] = lin(list[k + 5]);
      cols[i * 3 + 1] = lin(list[k + 6]);
      cols[i * 3 + 2] = lin(list[k + 7]);
    }
    bands.push({ x: (x + 0.5) * SCENERY_CELL, z: (z + 0.5) * SCENERY_CELL, mats, cols, fraction: hash2(x, z, seed) / 4294967296 });
    yield;
  }
  return bands;
}
