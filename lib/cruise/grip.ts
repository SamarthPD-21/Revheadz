import { roadPuddle, wetGrip } from "./forecast";
import type { Footing } from "./ground";
import { surfaceGrip, type Chassis } from "./handling";
import { classify, contact, edgeOf, roadEdgeWeight, type Contact } from "./surfaceContact";
import { bumpContact } from "./suspension";

/** Reused sample for callers that only want the ground record, not a wheel's classification. */
const scratch = contact();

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
export function groundUnder(footing: Readonly<Footing> | null, chassis: Readonly<Chassis>, x: number, z: number, conditions: Readonly<GripConditions>, out: Ground, sample: Contact = scratch): Ground {
  if (!footing) return set(out, "Tarmac", 1, false);
  sample.x = x; sample.z = z;
  classify(sample, footing, conditions.winter, conditions.snowCover, chassis.offRoad);
  if (sample.name === "Tarmac" && conditions.lightWet > 0.05) sample.name = "Wet tarmac";
  return set(out, sample.name, sample.mu, sample.loose);
}

/** Grip under this car's tyres: the surface's, times what its tyres make of it. */
export function gripUnder(ground: Readonly<Ground>, footing: Readonly<Footing> | null, chassis: Readonly<Chassis>, x: number, z: number, conditions: Readonly<GripConditions>, airborne: boolean, heaveVelocity: number, speed: number): number {
  if (airborne) return 0.02; // nothing to grip in the air: the wheels spin free
  const standing = footing?.road ? roadPuddle(conditions.wet, x, z) : footing?.depth ?? 0;
  const bump = bumpContact(heaveVelocity, speed);
  if (footing && !footing.road && footing.depth <= 0.05 && !conditions.winter) {
    const edge = edgeOf(footing);
    const on = edge >= 0 ? roadEdgeWeight(edge) : 0;
    if (on > 0) {
      const paved = surfaceGrip(chassis, on, false) * wetGrip(conditions.wet, false, standing);
      const loose = surfaceGrip(chassis, Math.max(0, ground.mu - on), true) * wetGrip(conditions.wet, true, standing);
      return (paved + loose) * bump;
    }
  }
  return surfaceGrip(chassis, ground.mu, ground.loose) * wetGrip(conditions.wet, ground.loose, standing) * bump;
}
