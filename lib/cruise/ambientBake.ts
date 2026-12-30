import type { Tier } from "./graphicsQuality";

const dx = [1,-1,0,0,1,-1,1,-1];
const dz = [0,0,1,-1,1,-1,-1,1];

/** High and Ultra: finer contacts, and horizons read out to these many grid steps. */
export const fineAmbient = (tier: Tier) => tier === "high" || tier === "ultra";
const RADII = [1, 3, 6, 12];
export const horizonPad = (tier: Tier) => fineAmbient(tier) ? RADII[RADII.length - 1] : 1;

/** Only hollows darken much: opposing horizons cancel on a steady hillside at every scale. */
function foldVisibility(h: Float32Array, k: number, stride: number, step: number) {
  let blocked = 0, enclosure = 0;
  for (let i = 0; i < 8; i += 2) {
    const a = dx[i] + stride * dz[i];
    const length = step * (i < 4 ? 1 : Math.SQRT2);
    let fold = 0, one = 0, two = 0;
    for (let n = 0; n < RADII.length; n++) {
      const r = RADII[n];
      const p = (h[k + a*r] - h[k]) / (r*length), q = (h[k - a*r] - h[k]) / (r*length);
      const e = p / Math.sqrt(1 + p*p), f = q / Math.sqrt(1 + q*q);
      fold = Math.max(fold, e + f);
      one = Math.max(one, e);
      two = Math.max(two, f);
    }
    // A little slack keeps the small ripples of open ground from mottling it.
    enclosure += Math.max(0, fold - 0.02);
    blocked += one + two;
  }
  return 1 - Math.min(0.56, (0.15 * blocked + 3.5 * enclosure) / 8);
}

export function skyVisibility(h: Float32Array, k: number, stride: number, step: number, tier: Tier) {
  if (fineAmbient(tier)) return foldVisibility(h, k, stride, step);
  const count = tier === "low" ? 4 : 8;
  let blocked = 0, opposite = 0, enclosure = 0;
  for (let i = 0; i < count; i++) {
    const offset = dx[i] + stride * dz[i];
    const slope = (h[k + offset] - h[k]) / (step * (i < 4 ? 1 : Math.SQRT2));
    const elevation = slope / Math.sqrt(1 + slope*slope);
    blocked += Math.max(0, elevation);
    // Opposing horizons cancel on a uniform incline, but add in a hollow.
    if (i % 2 === 0) opposite = elevation;
    else enclosure += Math.max(0, opposite + elevation);
  }
  return 1 - Math.min(0.56, (0.68 * blocked + 1.25 * enclosure) / count);
}

/** The same fold test on the coarse far lattice, so distant gullies keep their depth. */
export function farCavity(h: Float32Array, size: number, i: number, j: number, step: number) {
  if (i < 3 || j < 3 || i >= size - 3 || j >= size - 3) return 0;
  const k = j * size + i;
  let enclosure = 0;
  for (let axis = 0; axis < 8; axis += 2) {
    const a = dx[axis] + size * dz[axis];
    const length = step * (axis < 4 ? 1 : Math.SQRT2);
    let fold = 0;
    for (let r = 1; r <= 3; r += 2) {
      const p = (h[k + a*r] - h[k]) / (r*length), q = (h[k - a*r] - h[k]) / (r*length);
      fold = Math.max(fold, p / Math.sqrt(1 + p*p) + q / Math.sqrt(1 + q*q));
    }
    enclosure += Math.max(0, fold - 0.02);
  }
  return Math.min(0.5, 3.5 * enclosure / 8);
}

// Allow for the four-metre terrain grid as well as the mask filter. The fine presets keep the
// mark just past the crown, where it can be seen, with open ground left between trees.
export function contactRadius(crown: number, fine = false) {
  if (fine) return Math.min(11, 3.5 + crown * 1.25);
  return Math.min(14, 4.6 + crown * 0.86);
}

/** One scratch lattice per world. Adjacent masks share their outer samples. */
export class ContactMask {
  private data = new Float32Array(64 * 64);
  private n = 32;

  reset(tier: Tier, vertices: number) {
    this.n = tier === "low" ? vertices : tier === "medium" ? 32 : 64;
    this.data.fill(0);
  }

  stamp(x: number, z: number, radius: number, size: number, strength = 1) {
    const n = this.n, step = size / (n - 1);
    // Keep small footprints visible even at the centre of a coarse mask cell.
    radius = Math.max(radius, step);
    if (x < -radius || z < -radius || x > size + radius || z > size + radius) return;
    for (let j = Math.max(0, Math.ceil((z-radius)/step)); j < n && j*step <= z+radius; j++) {
      for (let i = Math.max(0, Math.ceil((x-radius)/step)); i < n && i*step <= x+radius; i++) {
        const f = Math.max(0, 1 - ((x-i*step)**2 + (z-j*step)**2) / (radius*radius));
        this.data[j*n+i] = Math.max(this.data[j*n+i], 0.34*strength*f*f);
      }
    }
  }

  sample(u: number, v: number) {
    const n = this.n, x = u*(n-1), z = v*(n-1);
    const i = Math.min(n-2, Math.floor(x)), j = Math.min(n-2, Math.floor(z));
    const a = x-i, b = z-j, k = j*n+i, m = this.data;
    return (1-b)*((1-a)*m[k]+a*m[k+1]) + b*((1-a)*m[k+n]+a*m[k+n+1]);
  }
}
