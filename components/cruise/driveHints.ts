export const HINT_STORAGE_KEY = "revheadz:cruise-hints";

export const HINT_ORDER = ["ignition", "pedals", "steering", "camera", "recovery", "pause"] as const;
export type HintId = (typeof HINT_ORDER)[number];

export const HINT_DEVICES = ["keyboard", "touch", "controller"] as const;
export type HintDevice = (typeof HINT_DEVICES)[number];

/** One-off tips that sit between lessons on a particular device. */
export const HINT_TIPS = ["softSteer"] as const;
export type HintTip = (typeof HINT_TIPS)[number];
export type ShownHint = HintId | HintTip;

export interface HintLabel {
  keys: string;
  action: string;
}

export const HINTS: Readonly<Record<HintId, { labels: Readonly<Record<HintDevice, HintLabel>> }>> = {
  ignition: {
    labels: {
      keyboard: { keys: "I", action: "Start the engine" },
      touch: { keys: "Start", action: "Start the engine" },
      controller: { keys: "L3", action: "Start the engine" },
    },
  },
  pedals: {
    labels: {
      keyboard: { keys: "W / S", action: "Gas / brake" },
      touch: { keys: "Gas / Brake", action: "Press a pedal" },
      controller: { keys: "RT / LT", action: "Gas / brake" },
    },
  },
  steering: {
    labels: {
      keyboard: { keys: "A / D", action: "Steer" },
      touch: { keys: "Arrows", action: "Hold to steer" },
      controller: { keys: "Left stick", action: "Steer" },
    },
  },
  camera: {
    labels: {
      keyboard: { keys: "C", action: "Change camera" },
      touch: { keys: "Camera", action: "Change camera" },
      controller: { keys: "Y / Triangle", action: "Change camera" },
    },
  },
  recovery: {
    labels: {
      keyboard: { keys: "B", action: "Back to the road" },
      touch: { keys: "Back to road", action: "Tap to get back on the road" },
      controller: { keys: "Back / Select", action: "Back to the road" },
    },
  },
  pause: {
    labels: {
      keyboard: { keys: "O / Esc", action: "Pause" },
      touch: { keys: "Menu", action: "Pause" },
      controller: { keys: "Start / Options", action: "Pause" },
    },
  },
};

const TILT_STEER_LABEL: HintLabel = { keys: "Tilt", action: "Turn the phone to steer" };
const SOFT_STEER_LABEL: HintLabel = { keys: "Slide down", action: "on a held arrow for gentler steering" };

export function hintLabel(id: ShownHint, device: HintDevice = "keyboard", tilt = false): HintLabel {
  if (id === "softSteer") return SOFT_STEER_LABEL;
  if (id === "steering" && device === "touch" && tilt) return TILT_STEER_LABEL;
  return HINTS[id].labels[device];
}

export type HintStatus = "active" | "done" | "skipped";
export type HintSource = "player" | "autopilot";

const MANUAL_HINTS: ReadonlySet<HintId> = new Set<HintId>(["pedals", "steering"]);

export function deviceCanProgress(device: HintDevice | null | undefined): device is HintDevice {
  return device === "keyboard" || device === "touch" || device === "controller";
}

/** Trigger travel that counts as pressing gas or brake on a controller. */
export const PAD_PEDAL_INTENT = 0.3;
/** Stick travel, after the deadzone, that counts as steering; drift stays well below it. */
export const PAD_STEER_INTENT = 0.5;
/** Phone tilt, -1 to 1, that counts as steering. */
export const TILT_STEER_INTENT = 0.35;
/** A held arrow eased to this pressure or below counts as softened steering. */
export const SOFT_STEER_PRESSURE = 0.85;
/** Arrow holds after which the soft steering tip steps aside unused. */
export const SOFT_TIP_HOLDS = 3;

export interface PadSample {
  pressed: number;
  steer: number;
  throttle: number;
  brake: number;
  lookX: number;
  lookY: number;
}

/** LT and RT (standard buttons 6 and 7) report "pressed" at light travel, so they count by travel alone. */
const PAD_TRIGGER_BITS = (1 << 6) | (1 << 7);

/** A deliberate controller input: a fresh button press, or a stick or trigger well past rest. */
export function padIntent(pad: PadSample): boolean {
  return (pad.pressed & ~PAD_TRIGGER_BITS) !== 0 || Math.abs(pad.steer) >= PAD_STEER_INTENT || pad.throttle >= PAD_PEDAL_INTENT || pad.brake >= PAD_PEDAL_INTENT ||
    Math.abs(pad.lookX) >= PAD_STEER_INTENT || Math.abs(pad.lookY) >= PAD_STEER_INTENT;
}

export const HINT_KEY_CODES: Readonly<Record<string, HintId>> = {
  KeyI: "ignition",
  KeyW: "pedals",
  KeyS: "pedals",
  ArrowUp: "pedals",
  ArrowDown: "pedals",
  KeyA: "steering",
  KeyD: "steering",
  ArrowLeft: "steering",
  ArrowRight: "steering",
  KeyC: "camera",
  KeyB: "recovery",
  KeyO: "pause",
  Escape: "pause",
};

export interface HintKeyEvent {
  code: string;
  repeat?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
}

export function hintForKey(event: HintKeyEvent): HintId | null {
  if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return null;
  return Object.prototype.hasOwnProperty.call(HINT_KEY_CODES, event.code) ? HINT_KEY_CODES[event.code] : null;
}

export interface HintStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface HintSnapshot {
  status: HintStatus;
  hint: HintId | null;
}

export interface HintGate {
  loaded: boolean;
  paused: boolean;
  hidden: boolean;
  failed?: boolean;
}

export function guidanceReady(gate: HintGate): boolean {
  return gate.loaded && !gate.paused && !gate.hidden && !gate.failed;
}

/** Manual pedal and steering lessons stay out of sight while autopilot drives; they return when it is off. */
export function hintForDriveMode<T extends ShownHint>(hint: T | null, autopilot: boolean): T | null {
  return hint && autopilot && (hint === "softSteer" || MANUAL_HINTS.has(hint as HintId)) ? null : hint;
}

export function visibleHint<T extends ShownHint>(hint: T | null, gate: HintGate): T | null {
  if (!hint || !guidanceReady(gate)) return null;
  return hint;
}

export function defaultHintStorage(): HintStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readStatus(storage: HintStorage | null): HintStatus {
  if (!storage) return "active";
  try {
    const raw = storage.getItem(HINT_STORAGE_KEY);
    if (!raw) return "active";
    const parsed = JSON.parse(raw) as { status?: unknown } | null;
    if (parsed && (parsed.status === "done" || parsed.status === "skipped")) return parsed.status;
  } catch {
    /* unavailable or unreadable storage starts guidance fresh */
  }
  return "active";
}

function readTips(storage: HintStorage | null): HintTip[] {
  if (!storage) return [];
  try {
    const raw = storage.getItem(HINT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { tips?: unknown } | null;
    if (!parsed || !Array.isArray(parsed.tips)) return [];
    return HINT_TIPS.filter((tip) => (parsed.tips as unknown[]).includes(tip));
  } catch {
    return [];
  }
}

function persist(storage: HintStorage | null, status: HintStatus, tips: ReadonlySet<HintTip>): void {
  if (!storage) return;
  try {
    storage.setItem(HINT_STORAGE_KEY, JSON.stringify(tips.size ? { status, tips: [...tips] } : { status }));
  } catch {
    /* completion still holds for this visit */
  }
}

function clearStored(storage: HintStorage | null): void {
  if (!storage) return;
  try {
    if (storage.removeItem) storage.removeItem(HINT_STORAGE_KEY);
    else storage.setItem(HINT_STORAGE_KEY, "");
  } catch {
    /* replay still works for this visit */
  }
}

export class DriveHintMachine {
  private readonly done = new Set<HintId>();
  private readonly tips: Set<HintTip>;
  private status: HintStatus;
  private snapshot: HintSnapshot;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly storage: HintStorage | null = defaultHintStorage()) {
    this.status = readStatus(storage);
    this.tips = new Set(readTips(storage));
    this.snapshot = { status: this.status, hint: this.current() };
  }

  getSnapshot = (): HintSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  current(): HintId | null {
    if (this.status !== "active") return null;
    for (const id of HINT_ORDER) if (!this.done.has(id)) return id;
    return null;
  }

  completed(id: HintId): boolean {
    return this.done.has(id);
  }

  tipDone(tip: HintTip): boolean {
    return this.tips.has(tip);
  }

  /** Marks a one-off tip as seen for good; it stays seen across visits until a replay. */
  finishTip(tip: HintTip): boolean {
    if (this.status !== "active" || this.tips.has(tip)) return false;
    this.tips.add(tip);
    persist(this.storage, this.status, this.tips);
    this.listeners.forEach((listener) => listener());
    return true;
  }

  record(id: HintId, source: HintSource = "player"): boolean {
    if (this.status !== "active") return false;
    if (!HINT_ORDER.includes(id)) return false;
    if (source === "autopilot" && MANUAL_HINTS.has(id)) return false;
    if (this.done.has(id)) return false;
    this.done.add(id);
    if (HINT_ORDER.every((hint) => this.done.has(hint))) {
      this.status = "done";
      persist(this.storage, "done", this.tips);
    }
    this.refresh();
    return true;
  }

  skip(): boolean {
    if (this.status !== "active") return false;
    this.status = "skipped";
    persist(this.storage, "skipped", this.tips);
    this.refresh();
    return true;
  }

  replay(): boolean {
    const changed = this.status !== "active" || this.done.size > 0 || this.tips.size > 0;
    this.done.clear();
    this.tips.clear();
    this.status = "active";
    clearStored(this.storage);
    this.refresh();
    return changed;
  }

  private refresh(): void {
    const hint = this.current();
    if (this.snapshot.status === this.status && this.snapshot.hint === hint) return;
    this.snapshot = { status: this.status, hint };
    this.listeners.forEach((listener) => listener());
  }
}

export interface HintRouterSnapshot {
  status: HintStatus;
  hint: ShownHint | null;
  device: HintDevice | null;
}

/** Turns real input from the active device into lesson progress, and shows that device's controls. */
export class DriveHintRouter {
  private device: HintDevice | null;
  private tilt = false;
  private softHolds = 0;
  private snapshot: HintRouterSnapshot;
  private readonly listeners = new Set<() => void>();
  private readonly offMachine: () => void;

  constructor(private readonly machine: DriveHintMachine, device: HintDevice | null = null) {
    this.device = deviceCanProgress(device) ? device : null;
    this.snapshot = this.makeSnapshot();
    this.offMachine = machine.subscribe(() => this.refresh());
  }

  getSnapshot = (): HintRouterSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  dispose(): void {
    this.offMachine();
    this.listeners.clear();
  }

  activeDevice(): HintDevice | null {
    return this.device;
  }

  /** Switches the prompts to another device; finished lessons stay finished. */
  setDevice(device: HintDevice | null): boolean {
    const next = deviceCanProgress(device) ? device : null;
    if (this.device === next) return false;
    this.device = next;
    this.refresh();
    return true;
  }

  /** A device went away: if it was the one being taught, carry on with the fallback. */
  deviceLost(device: HintDevice, fallback: HintDevice | null): boolean {
    return this.device === device && this.setDevice(fallback);
  }

  /** Whether touch steering comes from tilting the phone rather than the arrows. */
  setTilt(tilt: boolean): boolean {
    if (this.tilt === tilt) return false;
    this.tilt = tilt;
    this.refresh();
    return true;
  }

  keyDown(event: HintKeyEvent, gate: HintGate, autopilot = false): boolean {
    const id = hintForKey(event);
    if (!id || !MANUAL_HINTS.has(id)) return false;
    return this.record(id, gate, autopilot ? "autopilot" : "player");
  }

  action(id: HintId, gate: HintGate, source: HintSource = "player"): boolean {
    return this.record(id, gate, source);
  }

  ignition(running: boolean, gate: HintGate): boolean {
    return running && this.record("ignition", gate, "player");
  }

  /** One controller reading: deliberate input makes the controller the taught device and credits its pedals and stick. */
  pad(sample: PadSample, gate: HintGate, autopilot = false): boolean {
    if (!padIntent(sample)) return false;
    this.setDevice("controller");
    const source: HintSource = autopilot ? "autopilot" : "player";
    let moved = false;
    if ((sample.throttle >= PAD_PEDAL_INTENT || sample.brake >= PAD_PEDAL_INTENT) && !this.machine.completed("pedals")) moved = this.record("pedals", gate, source);
    if (Math.abs(sample.steer) >= PAD_STEER_INTENT && !this.machine.completed("steering")) moved = this.record("steering", gate, source) || moved;
    return moved;
  }

  /** Phone tilt, -1 to 1, read each frame while tilt steering is on. */
  tiltSteer(value: number, gate: HintGate, autopilot = false): boolean {
    if (this.device !== "touch" || !this.tilt || Math.abs(value) < TILT_STEER_INTENT || this.machine.completed("steering")) return false;
    return this.record("steering", gate, autopilot ? "autopilot" : "player");
  }

  /** A held arrow's pressure changed; easing it off finishes the soft steering tip. */
  softSteer(pressure: number, gate: HintGate): boolean {
    if (this.device !== "touch" || this.tilt || pressure > SOFT_STEER_PRESSURE || !guidanceReady(gate)) return false;
    return this.machine.finishTip("softSteer");
  }

  /** An arrow was let go; after a few holds without easing off the tip steps aside. */
  steerReleased(gate: HintGate, autopilot = false): boolean {
    if (this.snapshot.hint !== "softSteer" || autopilot || !guidanceReady(gate)) return false;
    this.softHolds += 1;
    if (this.softHolds < SOFT_TIP_HOLDS) return false;
    return this.machine.finishTip("softSteer");
  }

  skip(): boolean {
    return Boolean(this.device) && this.machine.skip();
  }

  /** Restarts the lessons; a running engine counts as the ignition lesson straight away. */
  replay(running = false, gate?: HintGate): boolean {
    if (!this.device) return false;
    this.softHolds = 0;
    const changed = this.machine.replay();
    if (running && gate) this.ignition(true, gate);
    return changed;
  }

  private record(id: HintId, gate: HintGate, source: HintSource): boolean {
    if (!this.device || !guidanceReady(gate)) return false;
    return this.machine.record(id, source);
  }

  private shown(): ShownHint | null {
    if (!this.device) return null;
    const base = this.machine.getSnapshot().hint;
    if (!base) return null;
    if (this.device === "touch" && !this.tilt && base !== "ignition" && base !== "pedals" && this.machine.completed("steering") && !this.machine.tipDone("softSteer")) return "softSteer";
    return base;
  }

  private makeSnapshot(): HintRouterSnapshot {
    return { status: this.machine.getSnapshot().status, hint: this.shown(), device: this.device };
  }

  private refresh(): void {
    const next = this.makeSnapshot();
    if (next.status === this.snapshot.status && next.hint === this.snapshot.hint && next.device === this.snapshot.device) return;
    this.snapshot = next;
    this.listeners.forEach((listener) => listener());
  }
}
