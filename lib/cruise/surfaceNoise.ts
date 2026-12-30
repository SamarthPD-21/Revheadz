/**
 * Code-generated surface maps: seeded periodic noise, the fields that describe each surface,
 * normals by finite difference and the packing into one texture.
 *
 * Packed detail channels (linear data, never sRGB):
 *   R = tangent-space normal X (towards +u), 0.5 is flat
 *   G = tangent-space normal Y (towards +v), 0.5 is flat
 *   B = dry roughness
 *   A = height, 0..1 over the kind's HEIGHT_RANGE (1 is the top; a flat map is all 1)
 * Normal Z is not stored: it is sqrt(1 - x² - y²).
 *
 * Row j of every buffer is v = (j + 0.5) / height. All fields repeat in v, the prop tiles in u too.
 */
import { clamp, hash2, lerp, smoothstep } from "./noise";

export const SURFACE_SEED = 1907;

export type DetailKind = "road" | "concrete" | "metal" | "timber" | "cobble";
export const DETAIL_KINDS: DetailKind[] = ["road", "concrete", "metal", "timber", "cobble"];

/** Lowest and highest height each field is stored between, m. */
export const HEIGHT_RANGE: Record<DetailKind, readonly [number, number]> = {
  road: [-0.013, 0.015], concrete: [-0.007, 0.003], metal: [-0.002, 0.002], timber: [-0.006, 0.004], cobble: [-0.014, 0.006],
};

/** The roughness each map is centred on; a material's own roughness is scaled by map / nominal. */
export const NOMINAL_ROUGHNESS: Record<DetailKind, number> = { road: 0.88, concrete: 0.88, metal: 0.48, timber: 0.88, cobble: 0.78 };

/** Metres covered by one tile, across and along. The road's u runs about 10.5 m, its v one 12 m dash period. */
const TILE_M: Record<DetailKind, [number, number]> = { road: [10.5, 12], concrete: [0.6, 0.6], metal: [0.8, 0.8], timber: [1.2, 1.2], cobble: [1.2, 1.2] };

/** Value noise in 0..1 over lattice coordinates, repeating every `px` by `py` cells. */
export function periodicNoise(seed: number): (x: number, y: number, px: number, py: number) => number {
  return (x, y, px, py) => {
    const xi = Math.floor(x), yi = Math.floor(y);
    const fx = x - xi, fy = y - yi;
    const x0 = ((xi % px) + px) % px, y0 = ((yi % py) + py) % py;
    const x1 = (x0 + 1) % px, y1 = (y0 + 1) % py;
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const a = hash2(x0, y0, seed), b = hash2(x1, y0, seed);
    const c = hash2(x0, y1, seed), d = hash2(x1, y1, seed);
    const top = a + (b - a) * sx;
    return (top + (c + (d - c) * sx - top) * sy) / 4294967296;
  };
}

const coarse = periodicNoise(SURFACE_SEED);
const fine = periodicNoise(SURFACE_SEED + 1);
const streaks = periodicNoise(SURFACE_SEED + 2);
const cellJitter = periodicNoise(SURFACE_SEED + 3);
const random = (i: number, k: number) => hash2(i, k, SURFACE_SEED + 4) / 4294967296;

/** A field writes height (m), roughness and, for the road, sRGB red, green and blue. */
type Field = (u: number, v: number, out: Float64Array) => void;

/** Repairs let into the lanes: centre and half size in u and v. */
const PATCHES = [0, 1, 2].map((i) => ({
  u: 0.18 + 0.64 * random(i, 0),
  v: (i + random(i, 1) * 0.6) / 3,
  halfU: 0.035 + 0.05 * random(i, 2),
  halfV: 0.025 + 0.05 * random(i, 3),
}));
const CRACKS = [0, 1, 2, 3].map((i) => ({ u: 0.14 + 0.72 * random(i, 4), v: random(i, 5), length: 0.08 + 0.2 * random(i, 6) }));
const WHEEL_TRACKS = [0.23, 0.37, 0.63, 0.77];

const roadField: Field = (u, v, out) => {
  const paved = smoothstep(0.097, 0.103, u) * (1 - smoothstep(0.897, 0.903, u));
  let height = 0, rough = 0, r = 0, g = 0, b = 0;
  if (paved < 1) {
    const stone = coarse(u * 110, v * 130, 110, 130) * 0.7 + fine(u * 260, v * 300, 260, 300) * 0.3 - 0.5;
    // Jittered aggregate with dark gaps and a sunlit lip, periodic along the road.
    const x = u * 156, y = v * 184;
    let nearest = 2, chip = 0;
    for (let j = Math.floor(y) - 1; j <= Math.floor(y) + 1; j++) {
      for (let i = Math.floor(x) - 1; i <= Math.floor(x) + 1; i++) {
        const dx = x - i - 0.2 - 0.6 * cellJitter(i, j, 156, 184);
        const dy = y - j - 0.2 - 0.6 * streaks(i, j, 156, 184);
        const d = dx * dx + dy * dy;
        if (d >= nearest) continue;
        nearest = d;
        chip = fine(i, j, 156, 184) - 0.5 + (dx - dy) * 0.48;
      }
    }
    const crown = 1 - smoothstep(0.09, 0.29, nearest);
    const aggregate = crown * (0.48 + chip) - 0.22;
    height = stone * 0.018 + aggregate * 0.012;
    rough = 0.95 + stone * 0.06;
    r = 91 + stone * 62 + aggregate * 92;
    g = 84 + stone * 58 + aggregate * 88;
    b = 71 + stone * 52 + aggregate * 80;
  }
  if (paved > 0) {
    const grain = coarse(u * 170, v * 200, 170, 200) * 0.65 + fine(u * 340, v * 400, 340, 400) * 0.35 - 0.5;
    const streak = streaks(u * 90, v * 3, 90, 3) - 0.5;
    let track = 0;
    for (const c of WHEEL_TRACKS) track = Math.max(track, 1 - Math.abs(u - c) / 0.05);
    const wear = track * (1 + streak * 0.5);
    let h = grain * 0.008 * (1 - 0.55 * wear);
    let q = 0.9 + grain * 0.1 - 0.15 * wear + streak * 0.05;
    const tone = grain * 34 + streak * 7;
    let cr = 56 + tone, cg = 57 + tone, cb = 61 + tone;
    const polish = 0.24 * wear;
    cr += (10 - cr) * polish;
    cg += (10 - cg) * polish;
    cb += (12 - cb) * polish;
    for (const p of PATCHES) {
      const dv = Math.abs(v - p.v);
      const edge = Math.max((Math.abs(u - p.u) - p.halfU) * 10.5, (Math.min(dv, 1 - dv) - p.halfV) * 12);
      if (edge > 0.04) continue;
      if (edge > -0.02) {
        h = 0.001;
        q = 0.68;
        cr = cg = 25;
        cb = 27;
      } else {
        h = grain * 0.005 + 0.001;
        q = 0.83 + grain * 0.08 - 0.08 * wear;
        cr = 47 + tone * 0.7 - 6 * wear;
        cg = 48 + tone * 0.7 - 6 * wear;
        cb = 51 + tone * 0.7 - 6 * wear;
      }
    }
    for (let i = 0; i < CRACKS.length; i++) {
      const c = CRACKS[i];
      const along = v - c.v - Math.floor(v - c.v);
      if (along > c.length || Math.abs(u - c.u) > 0.03) continue;
      const path = c.u + (streaks(along * 90, i, 32, 4) - 0.5) * 0.03;
      const crack = (1 - (Math.abs(u - path) * 10.5) / 0.02) * Math.min(1, Math.min(along, c.length - along) * 60);
      if (crack <= 0) continue;
      h -= crack * 0.004;
      q += crack * 0.05;
      cr += (12 - cr) * crack * 0.7;
      cg += (12 - cg) * crack * 0.7;
      cb += (14 - cb) * crack * 0.7;
    }
    height += (h - height) * paved;
    rough += (q - rough) * paved;
    r += (cr - r) * paved;
    g += (cg - g) * paved;
    b += (cb - b) * paved;
  }
  out[0] = height;
  out[1] = rough;
  out[2] = r;
  out[3] = g;
  out[4] = b;
};

const concreteField: Field = (u, v, out) => {
  const grain = coarse(u * 40, v * 40, 40, 40) - 0.5;
  const speck = fine(u * 96, v * 96, 96, 96) - 0.5;
  const pit = smoothstep(0.72, 0.88, streaks(u * 24, v * 24, 24, 24));
  // flakes broken out of the face, with a ragged outline
  const chip = smoothstep(0.66, 0.72, cellJitter(u * 9, v * 9, 9, 9) + speck * 0.12);
  out[0] = grain * 0.003 + speck * 0.0015 - pit * 0.003 - chip * 0.004;
  out[1] = 0.87 + grain * 0.12 + speck * 0.06 + pit * 0.07 + chip * 0.06;
};

const SPANGLES = 11;
const metalField: Field = (u, v, out) => {
  const x = u * SPANGLES, y = v * SPANGLES;
  const xi = Math.floor(x), yi = Math.floor(y);
  let near = 9, next = 9, id = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = (xi + dx + SPANGLES) % SPANGLES, cy = (yi + dy + SPANGLES) % SPANGLES;
      const px = xi + dx + cellJitter(cx, cy, SPANGLES, SPANGLES);
      const py = yi + dy + cellJitter(cx + 0.5, cy + 0.5, SPANGLES, SPANGLES);
      const d = Math.hypot(x - px, y - py);
      if (d < near) {
        next = near;
        near = d;
        id = hash2(cx, cy, SURFACE_SEED + 5) / 4294967296;
      } else if (d < next) next = d;
    }
  }
  const seam = 1 - smoothstep(0, 0.15, next - near);
  const brush = fine(u * 48, v * 48, 48, 48) - 0.5;
  out[0] = id * 0.0005 - seam * 0.0005 + brush * 0.0025;
  out[1] = 0.48 + (id - 0.5) * 0.22 + seam * 0.05 + brush * 0.04;
};

const timberField: Field = (u, v, out) => {
  const warp = coarse(u * 3, v * 6, 3, 6) * 5;
  const ring = streaks(u * 3, v * 48 + warp, 3, 48) - 0.5;
  const fibre = fine(u * 16, v * 96, 16, 96) - 0.5;
  const check = smoothstep(0.74, 0.9, cellJitter(u * 5, v * 56, 5, 56));
  out[0] = ring * 0.004 + fibre * 0.0025 - check * 0.004;
  out[1] = 0.86 + ring * 0.12 + fibre * 0.04 + check * 0.08;
};

/** Stone setts in staggered courses: an even number of courses so the stagger repeats. */
const SETTS = [6, 8] as const;
const cobbleField: Field = (u, v, out) => {
  const [columns, rows] = SETTS;
  const y = v * rows, row = Math.floor(y);
  const x = u * columns + (row % 2) * 0.5, column = Math.floor(x) % columns;
  const wobble = (fine(u * 32, v * 32, 32, 32) - 0.5) * 0.005;
  const edge = Math.min(Math.min(x % 1, 1 - (x % 1)) * (1.2 / columns), Math.min(y - row, row + 1 - y) * (1.2 / rows)) + wobble;
  const stone = smoothstep(0.004, 0.035, edge);
  const tone = cellJitter(column, row, columns, rows) - 0.5;
  const grain = coarse(u * 64, v * 64, 64, 64) - 0.5;
  out[0] = -0.012 + stone * (0.014 + tone * 0.005) + grain * 0.002;
  out[1] = 0.96 - stone * (0.22 + tone * 0.14) + grain * 0.06;
};

const FIELDS: Record<DetailKind, Field> = { road: roadField, concrete: concreteField, metal: metalField, timber: timberField, cobble: cobbleField };

/** Rows worked between two yields: about a millisecond at the largest size. */
const SLICE_ROWS = 8;

export const detailSlices = (height: number) => 2 * Math.ceil(height / SLICE_ROWS);
export const albedoSlices = (height: number) => Math.ceil(height / SLICE_ROWS);

/** One packed detail map (see the channel semantics above). */
export function* buildDetail(kind: DetailKind, width: number, height: number): Generator<void, Uint8Array<ArrayBuffer>> {
  const field = FIELDS[kind];
  const wrapU = kind !== "road";
  const out = new Float64Array(5);
  const heights = new Float32Array(width * height);
  const data = new Uint8Array(width * height * 4);
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      field((i + 0.5) / width, (j + 0.5) / height, out);
      heights[j * width + i] = out[0];
      data[(j * width + i) * 4 + 2] = Math.round(Math.min(0.99, Math.max(0.3, out[1])) * 255);
    }
    if (j % SLICE_ROWS === SLICE_ROWS - 1 || j === height - 1) yield;
  }
  const [low, high] = HEIGHT_RANGE[kind];
  const runU = (2 * TILE_M[kind][0]) / width, runV = (2 * TILE_M[kind][1]) / height;
  for (let j = 0; j < height; j++) {
    const below = ((j + height - 1) % height) * width, above = ((j + 1) % height) * width;
    for (let i = 0; i < width; i++) {
      const left = wrapU ? (i + width - 1) % width : Math.max(0, i - 1);
      const right = wrapU ? (i + 1) % width : Math.min(width - 1, i + 1);
      const du = Math.min(1, Math.max(-1, (heights[j * width + right] - heights[j * width + left]) / runU));
      const dv = Math.min(1, Math.max(-1, (heights[above + i] - heights[below + i]) / runV));
      const length = Math.sqrt(du * du + dv * dv + 1);
      const k = (j * width + i) * 4;
      data[k] = Math.round((-du / length) * 127.5 + 127.5);
      data[k + 1] = Math.round((-dv / length) * 127.5 + 127.5);
      data[k + 3] = Math.round(clamp((heights[j * width + i] - low) / (high - low), 0, 1) * 255);
    }
    if (j % SLICE_ROWS === SLICE_ROWS - 1 || j === height - 1) yield;
  }
  return data;
}

/** The unit normal a shader rebuilds from a packed texel's R and G. */
export function unpackNormal(r: number, g: number, out: [number, number, number]): void {
  out[0] = (r / 255) * 2 - 1;
  out[1] = (g / 255) * 2 - 1;
  out[2] = Math.sqrt(Math.max(0, 1 - out[0] * out[0] - out[1] * out[1]));
}

/** The road's sRGB colour before markings, from the same field as its detail map. */
export function* buildRoadAlbedo(width: number, height: number): Generator<void, Uint8ClampedArray> {
  const out = new Float64Array(5);
  const data = new Uint8ClampedArray(width * height * 4);
  for (let j = 0; j < height; j++) {
    for (let i = 0; i < width; i++) {
      roadField((i + 0.5) / width, (j + 0.5) / height, out);
      const k = (j * width + i) * 4;
      data[k] = out[2];
      data[k + 1] = out[3];
      data[k + 2] = out[4];
      data[k + 3] = 255;
    }
    if (j % SLICE_ROWS === SLICE_ROWS - 1 || j === height - 1) yield;
  }
  return data;
}

/* ---- the ground: one tile that repeats in u and v, R and G = micro-normal x and y, B = grit ---- */

/** Soil, grass, rock: the order of every per-material triple here. */
export type SurfaceMix = readonly [number, number, number];

/** Tile edge in texels and how far the relief is drawn, m, by graphics tier. */
export const SURFACE_TIERS = {
  low: { size: 0, reach: 0 },
  medium: { size: 256, reach: 45 },
  high: { size: 512, reach: 80 },
  ultra: { size: 512, reach: 120 },
} as const;
export type SurfaceTier = keyof typeof SURFACE_TIERS;
export const surfaceTier = (ring: number): SurfaceTier => (ring <= 3 ? "low" : ring <= 4 ? "medium" : ring <= 5 ? "high" : "ultra");

/** How much of the fade is spent at full strength. */
export const FADE_FROM = 0.45;
export const ROUGHNESS = { soil: 0.93, dampSoil: 0.68, grass: 0.86, dryGrass: 0.99, rock: 0.76, snow: 0.7 } as const;
export const RELIEF = { soil: 0.55, grass: 0.4, rock: 0.85 } as const;
/** Share of the relief that snow buries. */
export const SNOW_BURIES = 0.82;

export function surfaceWeights(stone: number, green: number, verge: number): SurfaceMix {
  const rock = clamp(stone, 0, 1);
  const grass = (1 - rock) * clamp(green, 0, 1) * (1 - clamp(verge, 0, 1) * 0.8);
  return [1 - rock - grass, grass, rock];
}

/** How much each axis plane (seen along x, y, z) contributes on a slope with this normal. */
export function projectionWeights(x: number, y: number, z: number): [number, number, number] {
  const wx = x ** 4, wy = y ** 4, wz = z ** 4;
  const total = Math.max(0.001, wx + wy + wz);
  return [wx / total, wy / total, wz / total];
}

export const surfaceFade = (dist: number, reach: number): number => 1 - smoothstep(reach * FADE_FROM, reach, dist);

export function surfaceRoughness([soil, grass, rock]: SurfaceMix, at: { dry: number; moist: number; snow: number }): number {
  const bare = soil * lerp(ROUGHNESS.soil, ROUGHNESS.dampSoil, at.moist)
    + grass * lerp(ROUGHNESS.grass, ROUGHNESS.dryGrass, at.dry)
    + rock * ROUGHNESS.rock;
  return lerp(bare, ROUGHNESS.snow, at.snow);
}

export const reliefStrength = ([soil, grass, rock]: SurfaceMix, snow: number): number =>
  (soil * RELIEF.soil + grass * RELIEF.grass + rock * RELIEF.rock) * (1 - SNOW_BURIES * snow);

/** Root-mean-square tilt of the ground's packed normals, before a material scales it. */
const GROUND_TILT = 0.4;
/** Height octaves of the ground tile: lattice cells across it, and amplitude. */
const GRAIN = [[9, 0.5], [21, 0.34], [47, 0.22], [64, 0.12]] as const;
const grain = GRAIN.map((_, k) => periodicNoise(SURFACE_SEED + 10 + k));
const gritBroad = periodicNoise(SURFACE_SEED + 14);
const gritFine = periodicNoise(SURFACE_SEED + 15);
const stoneX = periodicNoise(SURFACE_SEED + 16);
const stoneY = periodicNoise(SURFACE_SEED + 17);

/** Distances to the nearest and next jittered cell centres, repeating every `cells`. */
function cellDistances(x: number, y: number, cells: number, out: [number, number]): void {
  const xi = Math.floor(x), yi = Math.floor(y);
  let near = 9, next = 9;
  for (let j = yi - 1; j <= yi + 1; j++) {
    for (let i = xi - 1; i <= xi + 1; i++) {
      const dx = x - i - stoneX(i, j, cells, cells), dy = y - j - stoneY(i, j, cells, cells);
      const d = dx * dx + dy * dy;
      if (d < near) {
        next = near;
        near = d;
      } else if (d < next) next = d;
    }
  }
  out[0] = Math.sqrt(near);
  out[1] = Math.sqrt(next);
}

/** The packed ground tile, `size` texels square. */
export function* buildGround(size: number): Generator<void, Uint8Array<ArrayBuffer>> {
  const height = new Float32Array(size * size);
  const data = new Uint8Array(size * size * 4);
  const cell: [number, number] = [0, 0];
  let lowest = Infinity, highest = -Infinity;
  for (let j = 0; j < size; j++) {
    const v = j / size;
    for (let i = 0; i < size; i++) {
      const u = i / size;
      let h = 0;
      for (let k = 0; k < GRAIN.length; k++) {
        const [f, amp] = GRAIN[k];
        h += grain[k](u * f, v * f, f, f) * amp;
      }
      // pebbles stand proud, and broken cracks run between the larger blocks
      cellDistances(u * 32, v * 32, 32, cell);
      h += 0.16 * (1 - smoothstep(0.15, 0.6, cell[0]));
      cellDistances(u * 9, v * 9, 9, cell);
      h -= 0.3 * (1 - smoothstep(0, 0.14, cell[1] - cell[0])) * smoothstep(0.3, 0.6, gritBroad(u * 7, v * 7, 7, 7));
      height[j * size + i] = h;
      lowest = Math.min(lowest, h);
      highest = Math.max(highest, h);
      data[(j * size + i) * 4 + 2] = Math.round((gritBroad(u * 13, v * 13, 13, 13) * 0.6 + gritFine(u * 53, v * 53, 53, 53) * 0.4) * 255);
    }
    if (j % SLICE_ROWS === SLICE_ROWS - 1 || j === size - 1) yield;
  }
  const slopes = new Float32Array(size * size * 2);
  let square = 0;
  for (let j = 0; j < size; j++) {
    const below = ((j + size - 1) % size) * size, above = ((j + 1) % size) * size;
    for (let i = 0; i < size; i++) {
      const k = (j * size + i) * 2;
      slopes[k] = height[j * size + ((i + size - 1) % size)] - height[j * size + ((i + 1) % size)];
      slopes[k + 1] = height[below + i] - height[above + i];
      square += slopes[k] ** 2 + slopes[k + 1] ** 2;
    }
  }
  const gain = GROUND_TILT / Math.sqrt(square / (size * size));
  for (let j = 0; j < size; j++) {
    for (let i = 0; i < size; i++) {
      const at = j * size + i;
      const x = slopes[at * 2] * gain, y = slopes[at * 2 + 1] * gain;
      const limit = Math.min(1, 1 / Math.max(1e-6, Math.hypot(x, y)));
      data[at * 4] = Math.round((x * limit + 1) * 127.5);
      data[at * 4 + 1] = Math.round((y * limit + 1) * 127.5);
      data[at * 4 + 3] = Math.round(((height[at] - lowest) / (highest - lowest)) * 255);
    }
    if (j % SLICE_ROWS === SLICE_ROWS - 1 || j === size - 1) yield;
  }
  return data;
}
