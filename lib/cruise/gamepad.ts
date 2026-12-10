export const PAD = {
  up: 1 << 0, handbrake: 1 << 1, down: 1 << 2, camera: 1 << 3,
  headlights: 1 << 4, beam: 1 << 5,
  back: 1 << 8, menu: 1 << 9, ignition: 1 << 10,
  north: 1 << 12, south: 1 << 13, west: 1 << 14, east: 1 << 15,
} as const;

export interface PadState {
  index: number;
  steer: number;
  lookX: number;
  lookY: number;
  throttle: number;
  brake: number;
  held: number;
  pressed: number;
  active: boolean;
  activitySteer: number;
  activityThrottle: number;
  activityBrake: number;
}

export function createPadState(): PadState {
  return { index: -1, steer: 0, lookX: 0, lookY: 0, throttle: 0, brake: 0, held: 0, pressed: 0, active: false, activitySteer: 0, activityThrottle: 0, activityBrake: 0 };
}

export function stickSteering(value: number, deadzone = 0.12): number {
  if (!Number.isFinite(value) || Math.abs(value) <= deadzone) return 0;
  return Math.sign(value) * Math.min(1, (Math.abs(value) - deadzone) / (1 - deadzone));
}

export function readPad(pad: Pick<Gamepad, "index" | "mapping" | "connected" | "axes" | "buttons"> | null, out: PadState): void {
  let held = 0;
  let steer = 0;
  let throttle = 0;
  let brake = 0;
  const index = pad?.connected && pad.mapping === "standard" ? pad.index : -1;
  if (pad && index >= 0) {
    steer = stickSteering(pad.axes[0] ?? 0);
    throttle = Math.min(1, Math.max(0, pad.buttons[7]?.value || 0));
    brake = Math.min(1, Math.max(0, pad.buttons[6]?.value || 0));
    for (let i = 0; i < Math.min(17, pad.buttons.length); i++) {
      if (pad.buttons[i].pressed) held |= 1 << i;
    }
  }
  const lookX = pad && index >= 0 ? stickSteering(pad.axes[2] ?? 0) : 0;
  const lookY = pad && index >= 0 ? stickSteering(pad.axes[3] ?? 0) : 0;
  out.pressed = held & ~(index === out.index ? out.held : 0);
  out.active = index >= 0 && (out.pressed !== 0 || lookX !== 0 || lookY !== 0 || Math.abs(steer - out.activitySteer) > 0.025 ||
    Math.abs(throttle - out.activityThrottle) > 0.025 || Math.abs(brake - out.activityBrake) > 0.025);
  if (out.active || index < 0) {
    out.activitySteer = steer;
    out.activityThrottle = throttle;
    out.activityBrake = brake;
  }
  out.index = index;
  out.held = held;
  out.steer = steer;
  out.lookX = lookX;
  out.lookY = lookY;
  out.throttle = throttle;
  out.brake = brake;
}
