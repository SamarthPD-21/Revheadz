import { snowfallGrip, winterGrip } from "./seasons";
import type { Footing } from "./ground";
import { smoothstep } from "./noise";
import { roadHalfAt, WATER_Y } from "./road";
import type { Tier } from "./graphicsQuality";

/** How near the water's edge the shore is: 1 on the dry beach band, 0 at the waterline and up the bank. */
export const sandMask = (y: number): number =>
  smoothstep(WATER_Y + 0.08, WATER_Y + 0.55, y) * (1 - smoothstep(WATER_Y + 0.9, WATER_Y + 2.1, y));

/** Loose gravel kept along the road shoulder, in metres from the road edge. */
export const gravelMask = (edge: number): number => 1 - smoothstep(1.8, 5, edge);

export interface SurfaceMaterial {
  readonly id: number;
  readonly name: string;
  /** Drag at the wheels as a share of weight. */
  readonly drag: number;
  /** How quickly the tyres build their peak force: wider slip for loose, shifting ground. */
  readonly slip: number;
  /** Dust, powder or spray colour, sRGB hex. */
  readonly color: number;
  /** How long a thrown puff hangs, s. */
  readonly life: number;
  /** How strongly a tyre marks it, 0-1. */
  readonly rut: number;
  /** Relative tyre noise off this surface. */
  readonly gain: number;
  /** Centre frequency of the tyre noise, Hz. */
  readonly hz: number;
  /** Time constant of the noise swelling and fading, s. */
  readonly attack: number;
  /** Mark colour, sRGB hex. */
  readonly mark: number;
  /** How long a laid track lives, s. */
  readonly track: number;
}

function material(id: number, name: string, drag: number, slip: number, color: number, life: number, rut: number, gain: number, hz: number, attack: number, mark: number, track: number): SurfaceMaterial {
  return { id, name, drag, slip, color, life, rut, gain, hz, attack, mark, track };
}

export const road = material(0, "Tarmac", 0, 1, 0xb8bec7, 0.75, 1, 0, 520, 0.12, 0x0d0d0f, 14);
export const grass = material(1, "Grass", 0.032, 1, 0x827652, 0.85, 0.42, 0.55, 330, 0.13, 0x35331f, 11);
export const dirt = material(2, "Dirt", 0.046, 1, 0xb08860, 1.55, 0.62, 0.9, 540, 0.08, 0x3b3023, 18);
export const gravel = material(3, "Gravel", 0.039, 1.24, 0xb2a899, 0.92, 0.48, 1.35, 1080, 0.035, 0x46423b, 10);
export const sand = material(4, "Sand", 0.078, 1.12, 0xe3bf86, 1.25, 0.85, 0.74, 410, 0.16, 0x9a8460, 22);
export const snow = material(5, "Loose snow", 0.056, 1.34, 0xeaf5ff, 1.8, 0.64, 0.62, 720, 0.1, 0xa8b8c9, 13);
export const water = material(6, "Water", 0.35, 1, 0xdceafa, 0.72, 0, 1, 1500, 0.06, 0x5c6a78, 0);

/** Grip of the two loose shoulder layers, off-road tyre rating. */
export const SAND_MU = 0.46;
export const GRAVEL_MU = 0.49;

export const materials: readonly SurfaceMaterial[] = [road, grass, dirt, gravel, sand, snow, water];

export interface SurfaceTier {
  /** Share of suspended dust and powder puffs thrown. */
  readonly dust: number;
  /** Share of heavy ballistic grit particles thrown. */
  readonly grit: number;
  /** Size multiplier for grit, smaller on Ultra for finer grains. */
  readonly gritSize: number;
  /** Track lifetime multiplier. */
  readonly trackLife: number;
  /** Distance between laid track segments, m. */
  readonly trackStep: number;
  /** Track width multiplier. */
  readonly trackWidth: number;
}

export const SURFACE_TIERS: Record<Tier, SurfaceTier> = {
  low: { dust: 0.35, grit: 0, gritSize: 1.3, trackLife: 0.45, trackStep: 0.36, trackWidth: 0.9 },
  medium: { dust: 0.65, grit: 0.55, gritSize: 1.1, trackLife: 0.75, trackStep: 0.28, trackWidth: 1 },
  high: { dust: 1, grit: 1, gritSize: 0.9, trackLife: 1, trackStep: 0.22, trackWidth: 1.05 },
  ultra: { dust: 1.25, grit: 1.4, gritSize: 0.72, trackLife: 1.3, trackStep: 0.18, trackWidth: 1.1 },
};

export interface Contact {
  material: SurfaceMaterial;
  name: string;
  mu: number;
  loose: boolean;
  drag: number;
  slip: number;
  gain: number;
  hz: number;
  attack: number;
  /** World position the sample was taken at, m. */
  x: number;
  z: number;
  footing: Footing;
}

/** A reusable sample record for one wheel: nothing is allocated per step. */
export function contact(): Contact {
  return {
    material: road, name: road.name, mu: 1, loose: false, drag: road.drag, slip: road.slip,
    gain: road.gain, hz: road.hz, attack: road.attack, x: 0, z: 0,
    footing: { y: 0, dry: 0, depth: 0, d: 0, s: 0, road: true },
  };
}

function set(c: Contact, m: SurfaceMaterial, mu: number, name: string, loose: boolean): Contact {
  c.material = m;
  c.name = name;
  c.mu = mu;
  c.loose = loose;
  c.drag = m.drag;
  c.slip = m.slip;
  c.gain = m.gain;
  c.hz = m.hz;
  c.attack = m.attack;
  return c;
}

/** Signed metres off the road edge (+ off the road), or NaN when no road is near. */
export function edgeOf(f: Readonly<Footing>): number {
  if (!Number.isFinite(f.d) || !Number.isFinite(f.s)) return NaN;
  return Math.abs(f.d) - roadHalfAt(Math.max(0, f.s));
}

/** How much road the shoulder still grips at `edge` metres off the tarmac. */
export function roadEdgeWeight(edge: number): number {
  return 1 - smoothstep(0.3, 1.1, edge);
}

/**
 * Classifies the ground at `f` into the shared surface material, blending tarmac, gravel shoulder
 * and loose ground across the road edge and the beach across the shoreline. Water takes precedence
 * over winter; winter covers everything else in snow.
 */
export function classify(c: Contact, f: Readonly<Footing>, winter: boolean, cover: number, chassisOffRoad = 0.85): Contact {
  if (f.depth > 0.05) return set(c, water, 0.35, "Water", true);
  if (winter) {
    const mu = winterGrip(chassisOffRoad, f.road, c.x, c.z) * snowfallGrip(cover);
    return set(c, snow, mu, f.road ? "Packed snow / ice" : snow.name, !f.road);
  }
  const edge = edgeOf(f);
  const offRoadW = f.road ? 0 : Number.isFinite(edge) && edge >= 0 ? roadEdgeWeight(edge) : 0;
  const roadWeight = f.road ? 1 : offRoadW;
  const dry = Math.min(1, Math.max(0, f.dry));
  const grassMu = 0.64 - 0.1 * dry;
  const dirtW = smoothstep(0.6, 0.7, dry);
  const baseMu = grassMu + (0.55 - grassMu) * dirtW;
  const baseMaterial = dirtW >= 0.5 ? dirt : grass;
  const sandW = f.road ? 0 : sandMask(f.y);
  const nearEdge = !f.road && Number.isFinite(edge) && edge >= 0;
  const gravelW = nearEdge ? Math.max(0, gravelMask(edge)) * (1 - sandW) : 0;
  const sandShare = Math.min(1, Math.max(0, sandW));
  const gravelShare = Math.min(1 - sandShare, Math.max(0, gravelW));
  const baseShare = Math.max(0, 1 - sandShare - gravelShare);
  const offMu = baseMu * baseShare + SAND_MU * sandShare + GRAVEL_MU * gravelShare;
  const offDrag = (grass.drag + (dirt.drag - grass.drag) * dirtW) * baseShare + sand.drag * sandShare + gravel.drag * gravelShare;
  const offSlip = (grass.slip + (dirt.slip - grass.slip) * dirtW) * baseShare + sand.slip * sandShare + gravel.slip * gravelShare;
  const offGain = (grass.gain + (dirt.gain - grass.gain) * dirtW) * baseShare + sand.gain * sandShare + gravel.gain * gravelShare;
  const offHz = (grass.hz + (dirt.hz - grass.hz) * dirtW) * baseShare + sand.hz * sandShare + gravel.hz * gravelShare;
  const offAttack = (grass.attack + (dirt.attack - grass.attack) * dirtW) * baseShare + sand.attack * sandShare + gravel.attack * gravelShare;
  const offMaterial = sandShare >= gravelShare && sandShare >= baseShare ? sand : gravelShare > baseShare ? gravel : baseMaterial;
  if (roadWeight >= 0.999) return set(c, road, 1, "Tarmac", false);
  if (roadWeight <= 0.001) {
    set(c, offMaterial, offMu, offMaterial.name, true);
    c.drag = offDrag; c.slip = offSlip; c.gain = offGain; c.hz = offHz; c.attack = offAttack;
    return c;
  }
  const on = roadWeight;
  const off = 1 - on;
  c.material = on >= 0.5 ? road : offMaterial;
  c.name = on >= 0.5 ? "Tarmac" : offMaterial.name;
  c.mu = on + offMu * off;
  c.drag = offDrag * off;
  c.slip = on + offSlip * off;
  c.gain = offGain * off;
  c.hz = road.hz * on + offHz * off;
  c.attack = road.attack * on + offAttack * off;
  c.loose = on < 0.5;
  return c;
}

/** How readily this surface throws a suspended plume: no airborne, no dust in the wet. */
export function emission(load: number, airborne: boolean, wet: number, m: SurfaceMaterial): number {
  if (airborne || load <= 0 || m === road) return 0;
  const w = Math.min(1, Math.max(0, wet));
  const amount = Math.min(1.5, load);
  if (m === water || m === snow) return amount;
  return amount * (1 - smoothstep(0.12, 0.55, w));
}
