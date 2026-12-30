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

/** How far one species' crown may stray from its model: width and height factors, lean per metre of height. */
export interface Crown {
  width: [number, number];
  height: [number, number];
  lean: number;
}

/** The widest, most leaning crown of each species still fits its roadside clearance in full wind. */
export const CROWNS = {
  pine: { width: [0.9, 1.1], height: [0.9, 1.12], lean: 0.03 },
  broad: { width: [0.9, 1.05], height: [0.9, 1.12], lean: 0.025 },
  bush: { width: [0.9, 1.02], height: [0.9, 1.1], lean: 0.02 },
} satisfies Record<string, Crown>;

export const crownFor = (kind: string): Crown | undefined => (CROWNS as Record<string, Crown>)[kind];

export interface PlantVariation {
  width: number;
  height: number;
  leanX: number;
  leanZ: number;
  red: number;
  green: number;
  blue: number;
}

const roll = (qx: number, qz: number, seed: number) => hash2(qx, qz, seed) / 4294967296;

/**
 * One plant's own look, hashed from where it stands so the placement's random stream is untouched.
 * Coordinates are rounded to float32 first, so a plant read back from the tile cache looks the same.
 */
export function plantVariation(x: number, z: number, seed: number, crown: Crown, out = {} as PlantVariation): PlantVariation {
  const qx = Math.floor(Math.fround(x) * 16);
  const qz = Math.floor(Math.fround(z) * 16);
  out.width = crown.width[0] + (crown.width[1] - crown.width[0]) * roll(qx, qz, seed ^ 0x1b873593);
  out.height = crown.height[0] + (crown.height[1] - crown.height[0]) * roll(qx, qz, seed ^ 0x52dce729);
  const lean = crown.lean * roll(qx, qz, seed ^ 0x38495ab5);
  const towards = roll(qx, qz, seed ^ 0x7ed55d16) * Math.PI * 2;
  out.leanX = Math.cos(towards) * lean;
  out.leanZ = Math.sin(towards) * lean;
  const warm = roll(qx, qz, seed ^ 0x165667b1) * 2 - 1;
  out.red = 1 + warm * 0.1;
  out.green = 1 - Math.abs(warm) * 0.025;
  out.blue = 1 - warm * 0.12;
  return out;
}

/** Works out a tile's plant matrices and colours once, so refilling the instances is just copying. */
export function *readyPlants(list: number[], seed: number, crown?: Crown): Generator<void, PlantBand[]> {
  const cells = new Map<string, number[]>();
  for (let i = 0; i < list.length; i += 8) {
    // the tile cache keeps float32, so grouping at that precision puts a reloaded plant in the same cell
    const key = `${Math.floor(Math.fround(list[i]) / SCENERY_CELL)},${Math.floor(Math.fround(list[i + 2]) / SCENERY_CELL)}`;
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
  const own: PlantVariation = { width: 1, height: 1, leanX: 0, leanZ: 0, red: 1, green: 1, blue: 1 };
  const bands: PlantBand[] = [];
  for (const [key, cell] of cells) {
    const [x, z] = key.split(",").map(Number);
    const mats = new Float32Array(cell.length * 16);
    const cols = new Float32Array(cell.length * 3);
    for (let i = 0; i < cell.length; i++) {
      const k = cell[i];
      qn.setFromAxisAngle(up, list[k + 3]);
      p.set(list[k], list[k + 1], list[k + 2]);
      if (crown) plantVariation(list[k], list[k + 2], seed, crown, own);
      const scale = list[k + 4];
      m4.compose(p, qn, sc.set(scale * own.width, scale * own.height, scale * own.width));
      // a shear, not a tilt: the trunk's foot stays flat on the ground and the width axes stay level
      m4.elements[4] = own.leanX * m4.elements[5];
      m4.elements[6] = own.leanZ * m4.elements[5];
      m4.toArray(mats, i * 16);
      cols[i * 3] = lin(list[k + 5]) * own.red;
      cols[i * 3 + 1] = lin(list[k + 6]) * own.green;
      cols[i * 3 + 2] = lin(list[k + 7]) * own.blue;
    }
    bands.push({ x: (x + 0.5) * SCENERY_CELL, z: (z + 0.5) * SCENERY_CELL, mats, cols, fraction: hash2(x, z, seed) / 4294967296 });
    yield;
  }
  return bands;
}

/** Shared vertex tint multiplies the colour of each instance. Leaves are left to their own shader's shading. */
export function shadeBase(g: THREE.BufferGeometry) {
  const p = g.getAttribute("position");
  const leaf = g.getAttribute("foliage");
  const color = g.getAttribute("color") ?? new THREE.BufferAttribute(new Float32Array(p.count*3).fill(1), 3);
  g.computeBoundingBox();
  const { min, max } = g.boundingBox!;
  for (let i = 0; i < p.count; i++) {
    if (leaf?.getX(i)) continue;
    const f = 1 - 0.62 *(1 - (p.getY(i)-min.y)/Math.max(0.001, max.y-min.y))**2;
    color.setXYZ(i, color.getX(i)*f, color.getY(i)*f, color.getZ(i)*f);
  }
  g.setAttribute("color", color);
  return g;
}
