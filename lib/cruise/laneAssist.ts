import { UNDERSTEER, steerLock, type Chassis } from "./handling";
import { LANE_OFFSET, roadHalfAt, type RoadPoint } from "./road";

/** The car as the lane assist sees it, and what it remembers from one step to the next. */
export interface LaneCar {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  /** Yaw rate, rad/s. */
  readonly r: number;
  /** How far along the road it is, m. */
  readonly s: number;
  /** Seconds driven so far. */
  readonly time: number;
  /** Where across the road it steers for (+ right of the centre line), m. Updated in place. */
  lane: number;
  /** When the driver last steered, on the same clock as `time`. Updated in place. */
  lastSteerAt: number;
}

export interface LaneRoad {
  at(s: number, out: RoadPoint): RoadPoint;
}
export interface BendRoad {
  curvatureAt(s: number): number;
}

/** How tight the lane is `at` metres ahead, 1/m. */
export interface Bend {
  curvature: number;
  at: number;
}

const point: RoadPoint = { x: 0, y: 0, z: 0, heading: 0, curvature: 0, grade: 0 };
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * Lane assist: steers for a point on the lane a little way ahead (further at speed), the way
 * a driver looks up the road. The driver's input moves that point across the road; let go and it
 * drifts back to the middle of the lane you're in. It always heads on along the road, never back.
 * `width` is the car's and `speed` is in m/s. Returns the steering, -1 full left .. 1 full right.
 */
export function laneAssist(state: LaneCar, road: LaneRoad, chassis: Readonly<Pick<Chassis, "wheelbase" | "compliance">>, width: number, input: number, speed: number, dt: number): number {
  const limit = roadHalfAt(state.s) - Math.min(1.05, width / 2 + 0.15);
  let lane = state.lane;
  if (Math.abs(input) > 0.05) {
    state.lastSteerAt = state.time;
    lane += input * clamp(speed * 0.12, 1.2, 3.5) * dt;
  } else if (state.time - state.lastSteerAt > 1.2) {
    lane += ((lane >= 0 ? LANE_OFFSET : -LANE_OFFSET) - lane) * (1 - Math.exp(-1.4 * dt));
  }
  lane = state.lane = clamp(lane, -limit, limit);
  const p = road.at(state.s + (7 + speed * 0.5), point);
  const dx = p.x - Math.sin(p.heading) * lane - state.x;
  const dz = p.z + Math.cos(p.heading) * lane - state.z;
  const c = Math.cos(state.yaw);
  const sn = Math.sin(state.yaw);
  const alpha = Math.atan2(-dx * sn + dz * c, dx * c + dz * sn);
  // pure pursuit, less the yaw we already have (damps any sway)
  // the arc to that point, plus the extra lock the car's understeer needs to hold it
  const curv = (2 * Math.sin(alpha)) / Math.max(4, Math.hypot(dx, dz));
  const delta = Math.atan(chassis.wheelbase * curv) + (UNDERSTEER + chassis.compliance) * speed * speed * curv - state.r * 0.04;
  return clamp(delta / steerLock(speed), -1, 1);
}

/**
 * The road ahead, for a driver (or the autopilot) choosing a speed: how tight the lane is every
 * 2 m out to `ahead` m, or nothing when off the road. Written over `out` and its entries.
 */
export function bendsAhead(road: BendRoad, s: number, lane: number, ahead: number, offRoad: boolean, out: Bend[]): Bend[] {
  const count = offRoad ? 0 : Math.ceil(ahead / 2) + 1;
  for (let i = 0; i < count; i++) {
    const at = Math.min(ahead, i * 2);
    const k = road.curvatureAt(s + at);
    const curvature = Math.abs(k / Math.max(0.5, 1 - k * lane));
    if (i < out.length) { out[i].curvature = curvature; out[i].at = at; }
    else out.push({ curvature, at });
  }
  out.length = count;
  return out;
}
