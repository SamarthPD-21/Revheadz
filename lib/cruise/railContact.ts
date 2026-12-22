import { barrierAt } from "./barriers";
import type { Footing } from "./ground";
import type { RoadPoint } from "./road";

/** The car as the rails see it: where it is before the step, which way it points, and its size (m). */
export interface RailCar {
  x: number;
  z: number;
  yaw: number;
  width: number;
  length: number;
  bike: boolean;
}

/** What the rails are worked out from: the ground, the road, and which sides of it have a rail. */
export interface RailProbe {
  at(x: number, z: number, out: Footing): Footing;
}
export interface RailRoad {
  at(s: number, out: RoadPoint): RoadPoint;
}
export interface RailSides {
  has(s: number, side: 1 | -1): boolean;
}

/** What a step did against the rails. Reused: each check writes over the last one's. */
export interface RailResult {
  /** Where the car ends up. Only set when `railCheck` returns true. */
  x: number;
  z: number;
  /** The car's offset across the road at the last place looked at; NaN with no road near. Always set. */
  lastD: number;
  /** It was moving into the rail: everything below is set only then. */
  struck: boolean;
  /** Whether it glances off, and the heading it eases round to. */
  glance: boolean;
  glanceYaw: number;
  /** The share of its speed the car keeps, 0-1. */
  share: number;
  /** How hard the knock was, m/s (0 for a scrape), and its jolt through the camera, 0-1. */
  strength: number;
  jolt: number;
  /** Where the sparks fly from, how fast the car runs along the rail, and the road's direction there. */
  sparkX: number;
  sparkY: number;
  sparkZ: number;
  along: number;
  dirX: number;
  dirZ: number;
  /** Sparks to throw: not a whole number, one is thrown for each i from 0 that is below it. */
  sparks: number;
}

export const railResult = (): RailResult => ({
  x: 0, z: 0, lastD: NaN, struck: false, glance: false, glanceYaw: 0, share: 1, strength: 0, jolt: 0,
  sparkX: 0, sparkY: 0, sparkZ: 0, along: 0, dirX: 1, dirZ: 0, sparks: 0,
});

const footing: Footing = { y: 0, road: false, s: 0, d: 0, dry: 0, depth: 0 };
const point: RoadPoint = { x: 0, y: 0, z: 0, heading: 0, curvature: 0, grade: 0 };

/**
 * The guardrails, solid. If a step to (nx, nz) would carry the car through one (from the road, or
 * from the fields behind it) it stops at the rail: the speed along the rail is kept (less
 * the scrape), the speed into it is lost bar a small bounce, and the car is turned to glance
 * off along it. (wx, wz) is the car's velocity over the ground and v its speed, m/s.
 * Returns whether it touched a rail, with what came of it in `out`.
 */
export function railCheck(out: RailResult, car: Readonly<RailCar>, probe: RailProbe, road: RailRoad, rails: RailSides, nx: number, nz: number, wx: number, wz: number, v: number): boolean {
  out.struck = false;
  const start = probe.at(car.x, car.z, footing);
  out.lastD = start.d;
  const steps = Math.max(1, Math.ceil(Math.hypot(nx - car.x, nz - car.z)));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    if (railContact(out, car, probe, road, rails, car.x + (nx - car.x) * t, car.z + (nz - car.z) * t, wx, wz, v)) return true;
  }
  return false;
}

function railContact(out: RailResult, car: Readonly<RailCar>, probe: RailProbe, road: RailRoad, rails: RailSides, nx: number, nz: number, wx: number, wz: number, v: number): boolean {
  const f = probe.at(nx, nz, footing);
  const was = out.lastD;
  out.lastD = f.d;
  if (!Number.isFinite(f.d) || !Number.isFinite(was)) return false;
  const side = (Math.abs(was) > 0.01 ? Math.sign(was) : Math.sign(f.d)) as 1 | -1;
  if (!rails.has(f.s, side)) return false;
  const p = road.at(f.s, point);
  const angle = car.yaw - p.heading;
  const half = car.bike ? 0.4 : Math.abs(Math.cos(angle)) * car.width / 2 + Math.abs(Math.sin(angle)) * car.length / 2 + 0.08;
  const inner = barrierAt(f.s) - half;
  const outer = barrierAt(f.s) + half;
  const a0 = Math.abs(was);
  const a1 = side * f.d; // how far out on that side it would be
  let target: number;
  if (a0 < outer && a1 > inner) target = inner;
  else if (a0 >= outer && a1 < outer) target = outer;
  else return false;
  const rx = -Math.sin(p.heading), rz = Math.cos(p.heading);
  // the road's outward direction on that side, and along it
  const ox = rx * side;
  const oz = rz * side;
  const tx = Math.cos(p.heading);
  const tz = Math.sin(p.heading);
  const into = (wx * ox + wz * oz) * (target === inner ? 1 : -1); // speed towards the rail
  const along = wx * tx + wz * tz;
  const speed = Math.max(0.1, Math.hypot(wx, wz));
  // stay on the right side of it
  const push = (target - a1) * side;
  const cx = nx + rx * push;
  const cz = nz + rz * push;
  out.lastD = Number.isFinite(f.d) ? f.d + push : f.d;
  if (into > 0) {
    out.struck = true;
    // the speed into the rail is gone (a little bounces back); a glancing scrape costs hardly
    // anything along it, a hard hit more
    const keep = Math.abs(along) * (0.97 - Math.min(0.3, into * 0.015));
    const back = -into * 0.08 * (target === inner ? 1 : -1);
    const vx2 = tx * along * (keep / Math.max(0.1, Math.abs(along))) + ox * back;
    const vz2 = tz * along * (keep / Math.max(0.1, Math.abs(along))) + oz * back;
    // glance off: the nose eases round towards where it's now going, a little way back from the
    // rail so it doesn't grind along it
    const off = target === inner ? -1 : 1;
    out.glance = Math.hypot(vx2, vz2) > 1;
    if (out.glance) out.glanceYaw = Math.atan2(vz2 + oz * off * 0.6, vx2 + ox * off * 0.6);
    out.share = Math.min(1, Math.hypot(vx2, vz2) / speed);
    // a scrape at a shallow angle is just that: no knock through the car
    const knock = into < 1.5 ? 0 : into;
    out.strength = knock;
    out.jolt = Math.min(1, knock * knock / 400);
    // sparks off the steel where it touched
    out.sparks = Math.min(40, 2 + into * 3 + v * 0.1);
    out.sparkX = cx + ox * half * (target === inner ? 1 : -1);
    out.sparkZ = cz + oz * half * (target === inner ? 1 : -1);
    out.sparkY = probe.at(out.sparkX, out.sparkZ, footing).y + 0.5;
    out.along = along;
    out.dirX = tx;
    out.dirZ = tz;
  }
  out.x = cx;
  out.z = cz;
  return true;
}
