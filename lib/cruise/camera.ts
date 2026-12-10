export interface CameraVector { x: number; y: number; z: number }
export interface Damper { value: number; velocity: number }

export function dampCritical(s: Damper, target: number, frequency: number, dt: number): void {
  if (dt <= 0) return;
  const offset = s.value - target;
  const c = s.velocity + frequency * offset;
  const decay = Math.exp(-frequency * dt);
  s.value = target + (offset + c * dt) * decay;
  s.velocity = (s.velocity - frequency * c * dt) * decay;
}

export class CameraSpring {
  private readonly axis = { value: 0, velocity: 0 };
  readonly velocity = { x: 0, y: 0, z: 0 };

  reset(): void { this.velocity.x = this.velocity.y = this.velocity.z = 0; }

  step(position: CameraVector, target: CameraVector, frequency: number, dt: number): void {
    const a = this.axis;
    a.value = position.x; a.velocity = this.velocity.x;
    dampCritical(a, target.x, frequency, dt);
    position.x = a.value; this.velocity.x = a.velocity;
    a.value = position.y; a.velocity = this.velocity.y;
    dampCritical(a, target.y, frequency, dt);
    position.y = a.value; this.velocity.y = a.velocity;
    a.value = position.z; a.velocity = this.velocity.z;
    dampCritical(a, target.z, frequency, dt);
    position.z = a.value; this.velocity.z = a.velocity;
  }
}

export function cameraFloor(y: number, ground: number, water: number, clearance = 0.65): number {
  return Math.max(y, ground + clearance, water + clearance);
}

export function cameraSpeedFov(speed: number): number {
  const t = Math.min(1, Math.max(0, Math.abs(speed) / 80));
  return 10 * t * t * (3 - 2 * t);
}

export function cameraShake(speed: number, offRoad: boolean, enabled: boolean): number {
  if (!enabled) return 0;
  return Math.min(0.0009, Math.max(0, Math.abs(speed) - 50) * 0.000025) + (offRoad ? Math.min(0.0007, Math.abs(speed) * 0.000025) : 0);
}

export function orbitRecentering(now: number, lastInput: number): boolean { return now - lastInput >= 1.5; }

export type FilmShot = "trackside" | "low" | "helicopter";
export function filmShot(curvature: number, bridge: boolean, choice: number): FilmShot {
  if (bridge || Math.abs(curvature) > 1 / 180) return "helicopter";
  return choice < 0.5 ? "trackside" : "low";
}
export function filmDuration(choice: number): number { return 4 + Math.min(1, Math.max(0, choice)) * 4; }

export function cameraClearFraction(origin: CameraVector, end: CameraVector, height: (x: number, z: number) => number): number {
  const dx = end.x - origin.x, dy = end.y - origin.y, dz = end.z - origin.z;
  const length = Math.hypot(dx, dy, dz);
  const steps = Math.max(1, Math.ceil(length / 0.5));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    if (origin.y + dy * t < height(origin.x + dx * t, origin.z + dz * t) + 0.45) {
      return Math.max(0, (i - 2) / steps);
    }
  }
  return 1;
}
