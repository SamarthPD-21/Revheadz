import type { SimInput } from "../sim/types";

export interface InputHandlers {
  ignition(): void;
  shiftUp(): void;
  shiftDown(): void;
  neutral(): void;
  reverse?(): void;
}

interface InputOptions {
  space?: "blip" | "handbrake";
}

const BLIP_MS = 160;
const BLIP_THROTTLE = 0.65;

const THROTTLE_KEYS = new Set(["KeyW", "ArrowUp"]);
const BRAKE_KEYS = new Set(["KeyS", "ArrowDown"]);
const HANDLED = new Set([...THROTTLE_KEYS, ...BRAKE_KEYS, "KeyE", "KeyQ", "KeyN", "KeyI", "KeyX", "Space"]);

/**
 * Turns keyboard and on-screen controls into throttle/brake levels and discrete
 * commands. One code path serves mouse and touch (pointer events in the UI).
 */
export class InputManager {
  readonly space: NonNullable<InputOptions["space"]>;
  private keys = new Set<string>();
  private touchThrottle = 0;
  private touchBrake = false;
  private controllerThrottle = 0;
  private controllerBrake = 0;
  private controllerHandbrake = false;
  private readonly currentLevels: SimInput = { throttle: 0, brake: 0, handbrake: false };
  private blipUntil = 0;
  private attached = false;

  constructor(private readonly handlers: InputHandlers, { space = "handbrake" }: InputOptions = {}) {
    this.space = space;
  }

  get spaceLabel(): string {
    return this.space === "blip" ? "Throttle blip" : "Handbrake (hold)";
  }

  attach(target: Window = window): void {
    if (this.attached) return;
    this.attached = true;
    target.addEventListener("keydown", this.onKeyDown);
    target.addEventListener("keyup", this.onKeyUp);
    target.addEventListener("blur", this.clear);
    // iOS doesn't always blur on an app switch or screen lock; a pedal held then would stick on
    target.document?.addEventListener("visibilitychange", this.onVisibility);
  }

  detach(target: Window = window): void {
    if (!this.attached) return;
    this.attached = false;
    target.removeEventListener("keydown", this.onKeyDown);
    target.removeEventListener("keyup", this.onKeyUp);
    target.removeEventListener("blur", this.clear);
    target.document?.removeEventListener("visibilitychange", this.onVisibility);
    this.clear();
  }

  setTouchThrottle(v: number): void {
    this.touchThrottle = Math.min(1, Math.max(0, v));
  }

  setTouchBrake(on: boolean): void {
    this.touchBrake = on;
  }

  setController(throttle: number, brake: number, handbrake: boolean): void {
    this.controllerThrottle = Math.min(1, Math.max(0, throttle));
    this.controllerBrake = Math.min(1, Math.max(0, brake));
    this.controllerHandbrake = handbrake;
  }

  blip(now = performance.now()): void {
    this.blipUntil = now + BLIP_MS;
  }

  /** Current throttle and brake, whichever device they come from (keyboard, touch, blip). */
  levels(now = performance.now()): SimInput {
    let throttle = Math.max(this.touchThrottle, this.controllerThrottle);
    for (const k of THROTTLE_KEYS) if (this.keys.has(k)) throttle = 1;
    if (now < this.blipUntil) throttle = Math.max(throttle, BLIP_THROTTLE);
    let brake = this.touchBrake;
    for (const k of BRAKE_KEYS) if (this.keys.has(k)) brake = true;
    const handbrake = this.controllerHandbrake || (this.space === "handbrake" && this.keys.has("Space"));
    this.currentLevels.throttle = throttle;
    this.currentLevels.brake = brake ? 1 : this.controllerBrake;
    this.currentLevels.handbrake = handbrake;
    return this.currentLevels;
  }

  /** True while a keyboard key (KeyboardEvent.code) is held. */
  isKeyDown(code: string): boolean {
    return this.keys.has(code);
  }

  /** True while the throttle is being driven from the on-screen slider. */
  get touchingThrottle(): boolean {
    return this.touchThrottle > 0;
  }

  /** Writes the current levels into the simulation input. */
  apply(out: SimInput, now = performance.now()): void {
    const l = this.levels(now);
    out.throttle = l.throttle;
    out.brake = l.brake;
    out.handbrake = l.handbrake;
  }

  private onVisibility = (e: Event) => {
    if ((e.currentTarget as Document).visibilityState !== "visible") this.clear();
  };

  private clear = () => {
    this.setController(0, 0, false);
    this.keys.clear();
    this.touchThrottle = 0;
    this.touchBrake = false;
    this.blipUntil = 0;
  };

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || !HANDLED.has(e.code)) return;
    // Let focused form controls (e.g. the volume slider) keep their arrow keys.
    const el = e.target as HTMLElement | null;
    if (el?.tagName === "INPUT" && e.code.startsWith("Arrow")) return;
    e.preventDefault();
    if (e.repeat) return;
    this.keys.add(e.code);
    switch (e.code) {
      case "Space": if (this.space === "blip") this.blip(); break;
      case "KeyE": this.handlers.shiftUp(); break;
      case "KeyQ": this.handlers.shiftDown(); break;
      case "KeyN": this.handlers.neutral(); break;
      case "KeyX": this.handlers.reverse?.(); break;
      case "KeyI": this.handlers.ignition(); break;
    }
  };

  private onKeyUp = (e: KeyboardEvent) => {
    if (!HANDLED.has(e.code)) return;
    if (e.code === "Space") e.preventDefault(); // stop a focused button "clicking" on space-up
    this.keys.delete(e.code);
  };
}
