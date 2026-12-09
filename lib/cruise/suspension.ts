export interface Spring {
  value: number;
  velocity: number;
}

/** Small undulations below the terrain mesh's spacing, sampled at each wheel. */
export function roughHeight(x: number, z: number, dry: number): number {
  const amplitude = 0.025 + 0.05 * Math.min(1, Math.max(0, dry));
  return amplitude * (Math.sin(x * 0.91 + z * 0.43) * 0.55 + Math.sin(x * 1.73 - z * 1.21) * 0.3 + Math.sin(x * 0.37 + z * 1.03) * 0.15);
}

export function stepSpring(s: Spring, target: number, dt: number, limit: number): void {
  const steps = Math.max(1, Math.ceil(dt * 240));
  const h = Math.min(0.1, Math.max(0, dt)) / steps;
  target = Math.max(-limit, Math.min(limit, target));
  for (let i = 0; i < steps; i++) {
    s.velocity += ((target - s.value) * 120 - s.velocity * 15) * h;
    s.value += s.velocity * h;
    if (Math.abs(s.value) > limit) {
      s.value = Math.sign(s.value) * limit;
      s.velocity = 0;
    }
  }
}

/** Grip lost briefly when the springs unload, capped well short of losing contact. */
export const bumpContact = (velocity: number, speed: number) => 1 - Math.min(0.12, Math.abs(velocity) * 0.18) * Math.min(1, Math.abs(speed) / 12);

export function cameraSway(time: number, speed: number, loose: boolean): [number, number] {
  const amplitude = (loose ? 0.0009 : 0.00025) * Math.min(1, (Math.abs(speed) / 28) ** 2);
  return [amplitude * Math.sin(time * 4.1), amplitude * 0.6 * Math.sin(time * 3.3 + 1.3)];
}
