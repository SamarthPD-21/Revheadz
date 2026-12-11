import { smoothstep } from "./noise";

export type RoadSurface = "fresh" | "aged" | "bridge" | "concrete";
export const JOINT_SPACING = 24;
export const RUMBLE_SPACING = 0.8;

export function roadSurfaceAt(s: number, bridge: boolean, halfWidth: number): RoadSurface {
  if (bridge) return "bridge";
  const section = Math.floor(Math.max(0, s) / 480) % 7;
  return halfWidth > 6 && section === 3 ? "concrete" : section === 0 || section === 4 ? "fresh" : "aged";
}

export function roadRoarGain(surface: RoadSurface, speedKmh: number): number {
  const moving = smoothstep(0, 140, Math.abs(speedKmh));
  return moving * (surface === "fresh" ? 0.26 : surface === "aged" ? 0.43 : surface === "bridge" ? 0.37 : 0.34);
}

export function roadRoarHz(surface: RoadSurface, speedKmh: number): number {
  const base = surface === "fresh" ? 95 : surface === "aged" ? 165 : surface === "bridge" ? 75 : 230;
  return base + Math.min(160, Math.abs(speedKmh) * 0.65);
}

export function rumbleContact(curvature: number, lane: number, halfWidth: number, carWidth: number): number {
  if (Math.abs(curvature) < 1 / 125) return 0;
  const outside = curvature > 0 ? -1 : 1;
  const wheel = lane * outside + carWidth / 2 - 0.15;
  return smoothstep(halfWidth - 0.95, halfWidth - 0.65, wheel) * (1 - smoothstep(halfWidth + 0.05, halfWidth + 0.4, wheel));
}

export function crossedJoint(previous: number, current: number, bridge: boolean): boolean {
  return bridge && Math.abs(current - previous) < JOINT_SPACING * 2 && Math.floor(previous / JOINT_SPACING) !== Math.floor(current / JOINT_SPACING);
}

export function speedBlurAmount(speedKmh: number, enabled: boolean): number {
  return enabled ? 0.0035 * smoothstep(200, 320, Math.abs(speedKmh)) : 0;
}

export function windBuffet(speedKmh: number, time: number): number {
  return 0.00065 * smoothstep(80, 280, Math.abs(speedKmh)) * (Math.sin(time * 7.1) * 0.65 + Math.sin(time * 11.7 + 1.4) * 0.35);
}

export class RoadFeedback {
  surface: RoadSurface = "aged";
  rumble = 0;
  joint = 0;
  bump = 0;
  private previous = NaN;

  step(s: number, bridge: boolean, half: number, curvature: number, lane: number, width: number, speed: number, onRoad: boolean, dt: number): void {
    this.surface = roadSurfaceAt(s, bridge, half);
    this.rumble = onRoad ? rumbleContact(curvature, lane, half, width) * smoothstep(5, 45, Math.abs(speed)) : 0;
    this.joint = onRoad && crossedJoint(this.previous, s, bridge) ? Math.min(1, Math.abs(speed) / 100) : 0;
    this.bump = this.bump * Math.exp(-22 * dt) + this.joint * 0.008;
    this.previous = s;
  }
}
