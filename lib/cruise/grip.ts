import { roadPuddle, wetGrip } from "./forecast";
import type { Footing } from "./ground";
import { surfaceGrip, type Chassis } from "./handling";
import { snowfallGrip, winterGrip } from "./seasons";
import { bumpContact } from "./suspension";

/** The weather and season as the tyres feel them. */
export interface GripConditions {
  /** How wet the ground is, 0-1: takes grip away. */
  wet: number;
  /** How wet the road is drawn, 0-1: only decides whether tarmac is called wet. */
  lightWet: number;
  winter: boolean;
  /** Fresh snow over the packed surface (see `freshSnow`). */
  snowCover: number;
}

/** What's under the tyres, and its grip for an ordinary road tyre. */
export interface Ground {
  name: string;
  mu: number;
  loose: boolean;
}

function set(out: Ground, name: string, mu: number, loose: boolean): Ground {
  out.name = name;
  out.mu = mu;
  out.loose = loose;
  return out;
}

/** The surface at (x, z), written into `out`. With no footing yet it's dry tarmac. */
export function groundUnder(footing: Readonly<Footing> | null, chassis: Readonly<Chassis>, x: number, z: number, conditions: Readonly<GripConditions>, out: Ground): Ground {
  if (!footing) return set(out, "Tarmac", 1, false);
  const { road, depth, dry } = footing;
  if (depth > 0.05) return set(out, "Water", 0.35, true);
  if (conditions.winter) return set(out, road ? "Packed snow / ice" : "Loose snow", winterGrip(chassis.offRoad, road, x, z) * snowfallGrip(conditions.snowCover), !road);
  if (road) return set(out, conditions.lightWet > 0.05 ? "Wet tarmac" : "Tarmac", 1, false);
  // grass grips better than loose dry dirt and sand
  return dry > 0.6 ? set(out, "Dirt", 0.55, true) : set(out, "Grass", 0.64 - 0.1 * dry, true);
}

/** Grip under this car's tyres: the surface's, times what its tyres make of it. */
export function gripUnder(ground: Readonly<Ground>, footing: Readonly<Footing> | null, chassis: Readonly<Chassis>, x: number, z: number, conditions: Readonly<GripConditions>, airborne: boolean, heaveVelocity: number, speed: number): number {
  if (airborne) return 0.02; // nothing to grip in the air: the wheels spin free
  const standing = footing?.road ? roadPuddle(conditions.wet, x, z) : footing?.depth ?? 0;
  return surfaceGrip(chassis, ground.mu, ground.loose) * wetGrip(conditions.wet, ground.loose, standing) * bumpContact(heaveVelocity, speed);
}
