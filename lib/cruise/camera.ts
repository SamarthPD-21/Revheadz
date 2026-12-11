export interface CameraVector { x: number; y: number; z: number }
export interface Damper { value: number; velocity: number; previousTarget?: number }

export function dampCritical(s: Damper, target: number, frequency: number, dt: number): void {
  if (dt <= 0) return;
  const offset = s.value - target;
  const c = s.velocity + frequency * offset;
  const decay = Math.exp(-frequency * dt);
  s.value = target + (offset + c * dt) * decay;
  s.velocity = (s.velocity - frequency * c * dt) * decay;
}

export function dampTracking(s: Damper, target: number, frequency: number, dt: number): void {
  if (dt <= 0) return;
  const previous = s.previousTarget ?? target;
  const rate = (target - previous) / dt;
  const offset = s.value - previous + 2 * rate / frequency;
  const relativeVelocity = s.velocity - rate;
  const c = relativeVelocity + frequency * offset;
  const decay = Math.exp(-frequency * dt);
  s.value = target - 2 * rate / frequency + (offset + c * dt) * decay;
  s.velocity = rate + (relativeVelocity - frequency * c * dt) * decay;
  s.previousTarget = target;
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
  return 8 * t * t * (3 - 2 * t);
}

export function cameraShake(speed: number, offRoad: boolean, enabled: boolean): number {
  if (!enabled) return 0;
  return Math.min(0.0009, Math.max(0, Math.abs(speed) - 200 / 3.6) * 0.000025) + (offRoad ? Math.min(0.0007, Math.abs(speed) * 0.000025) : 0);
}

export function orbitRecentering(now: number, lastInput: number): boolean { return now - lastInput >= 1.5; }

export type FilmShot = "trackside" | "low" | "helicopter" | "orbit";
export function filmShot(curvature: number, bridge: boolean, choice: number): FilmShot {
  if (bridge || Math.abs(curvature) > 1 / 180) return "helicopter";
  return choice < 0.4 ? "trackside" : choice < 0.8 ? "orbit" : "low";
}
export function filmDuration(choice: number): number { return 4 + Math.min(1, Math.max(0, choice)) * 4; }

export function cameraClearFraction(origin: CameraVector, end: CameraVector, height: (x: number, z: number) => number, clearance = 0.45): number {
  const dx = end.x - origin.x, dy = end.y - origin.y, dz = end.z - origin.z;
  const length = Math.hypot(dx, dy, dz);
  const steps = Math.max(1, Math.ceil(length / 0.5));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    if (origin.y + dy * t < height(origin.x + dx * t, origin.z + dz * t) + clearance) {
      return Math.max(0, (i - 2) / steps);
    }
  }
  return 1;
}

export class FollowRig {
  readonly heading = { value: 0, velocity: 0 };
  readonly grade = { value: 0, velocity: 0 };
  readonly speed = { value: 0, velocity: 0 };
  readonly orbitYaw = { value: 0, velocity: 0 };
  readonly orbitPitch = { value: 0, velocity: 0 };
  readonly bank = { value: 0, velocity: 0 };
  readonly bend = { value: 0, velocity: 0 };
  readonly position = { x: 0, y: 0, z: 0 };
  readonly target = { x: 0, y: 0, z: 0 };
  readonly input = {
    x: 0, y: 0, z: 0, yaw: 0, slip: 0, speed: 0, length: 4.5, roof: 1.8,
    grade: 0, turn: 0, aspect: 16 / 9, far: false, orbitYaw: 0, orbitPitch: 0,
  };

  step(dt: number, snap: boolean): void {
    const i = this.input;
    const slip = Math.abs(i.speed) >= 5 && i.speed > 0 && Math.abs(i.slip) < Math.PI / 3 ? i.slip : 0;
    const travel = i.yaw + Math.max(-0.5, Math.min(0.5, slip)) * 0.55;
    dampCameraAngle(this.heading, travel, i.far ? 5 : 7, dt, snap);
    this.update(this.grade, Math.max(-0.15, Math.min(0.15, Math.atan(i.grade))), i.far ? 2.4 : 3, dt, snap);
    if (snap) { this.speed.value = Math.min(1, Math.abs(i.speed) / 80); this.speed.velocity = 0; }
    else dampCritical(this.speed, Math.min(1, Math.abs(i.speed) / 80), 2.5, dt);
    dampCameraAngle(this.orbitYaw, i.orbitYaw, 10, dt, snap);
    this.update(this.orbitPitch, i.orbitPitch, 10, dt, snap);
    this.update(this.bank, Math.max(-0.025, Math.min(0.025, i.turn * i.speed * 0.0008)), 3, dt, snap);
    const narrow = Math.max(1, Math.min(2.4, 1.25 / i.aspect));
    const length = Math.max(2.8, i.length);
    const back = length * (i.far ? 3.2 : 2.2) * narrow * (1 + this.speed.value * 0.08);
    const up = length * (i.far ? 0.85 : 0.55) * Math.sqrt(narrow);
    const pitch = Math.atan2(up, back) + this.orbitPitch.value - this.grade.value;
    const radius = Math.hypot(up, back);
    const yaw = this.heading.value + Math.PI + this.orbitYaw.value;
    this.position.x = i.x + Math.cos(yaw) * Math.cos(pitch) * radius;
    this.position.y = i.y + Math.sin(pitch) * radius;
    this.position.z = i.z + Math.sin(yaw) * Math.cos(pitch) * radius;
    const orbiting = Math.min(1, Math.abs(this.orbitYaw.value) + Math.abs(this.orbitPitch.value) * 2);
    const ahead = length * (i.far ? 0.55 : 0.3) * (1 - orbiting);
    this.update(this.bend, 0.18 * Math.tanh(i.turn * (i.far ? 0.65 : 0.35) / 0.18), 4, dt, snap);
    const bend = this.bend.value;
    this.target.x = i.x + Math.cos(this.heading.value + bend) * ahead;
    this.target.y = i.y + Math.max(i.roof * 0.8, length * (i.far ? 0.55 : 0.4)) + Math.tan(this.grade.value) * ahead;
    this.target.z = i.z + Math.sin(this.heading.value + bend) * ahead;
  }

  private update(state: Damper, target: number, frequency: number, dt: number, snap: boolean): void {
    if (snap) { state.value = target; state.velocity = 0; state.previousTarget = target; }
    else dampTracking(state, target, frequency, dt);
  }
}

export function angleDelta(angle: number): number { return Math.atan2(Math.sin(angle), Math.cos(angle)); }

const FOLLOW_PITCH_TAN = Math.tan(25 * Math.PI / 180);

export function clampFollowPitch(position: CameraVector, target: CameraVector): void {
  const horizontal = Math.hypot(position.x - target.x, position.z - target.z);
  position.y = Math.min(position.y, target.y + horizontal * FOLLOW_PITCH_TAN);
}

export const CAMERA_ANGULAR_SPEED = 2.8;

export function dampCameraAngle(state: Damper, target: number, frequency: number, dt: number, snap = false): void {
  target = state.value + angleDelta(target - state.value);
  if (snap) {
    state.value = target;
    state.velocity = 0;
    state.previousTarget = target;
    return;
  }
  if (dt <= 0) return;
  const previous = state.value;
  const continuousTarget = state.previousTarget ?? target;
  if (Math.abs(target - continuousTarget) > CAMERA_ANGULAR_SPEED * dt) {
    state.previousTarget = target;
  }
  dampTracking(state, target, frequency, dt);
  const limit = CAMERA_ANGULAR_SPEED * dt;
  state.value = previous + Math.max(-limit, Math.min(limit, state.value - previous));
  state.velocity = Math.max(-CAMERA_ANGULAR_SPEED, Math.min(CAMERA_ANGULAR_SPEED, state.velocity));
}

export class CameraObstruction {
  distance = 0;
  private limit = Infinity;
  private hold = 0;

  step(clear: number, length: number, dt: number, snap: boolean): number {
    if (snap) {
      this.distance = clear;
      this.limit = clear;
      this.hold = 0;
    } else if (dt > 0) {
      if (clear < this.limit - 0.15) {
        this.limit = clear;
        this.hold = 0.22;
      } else if (clear <= this.limit + 0.15 && clear < length - 0.15) {
        this.limit = Math.min(clear, this.limit);
        this.hold = 0.22;
      } else {
        this.hold = Math.max(0, this.hold - dt);
        if (this.hold === 0) this.limit = clear;
      }
      const target = Math.min(clear, this.limit);
      this.distance += (target - this.distance) * -Math.expm1(-(target < this.distance ? 35 : 2.5) * dt);
      this.distance = Math.min(clear, this.distance);
    }
    return Math.min(length, Math.max(0, this.distance));
  }
}
