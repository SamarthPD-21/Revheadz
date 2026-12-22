export const HINT_STORAGE_KEY = "revheadz:cruise-hints";

export const HINT_ORDER = ["ignition", "pedals", "steering", "camera", "recovery", "pause"] as const;
export type HintId = (typeof HINT_ORDER)[number];

export const HINT_DEVICES = ["keyboard", "touch", "controller"] as const;
export type HintDevice = (typeof HINT_DEVICES)[number];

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
      touch: { keys: "Pedals", action: "Gas / brake" },
      controller: { keys: "RT / LT", action: "Gas / brake" },
    },
  },
  steering: {
    labels: {
      keyboard: { keys: "A / D", action: "Steer" },
      touch: { keys: "Steer pads", action: "Steer" },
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
      touch: { keys: "Back to road", action: "Back to the road" },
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

export function hintLabel(id: HintId, device: HintDevice = "keyboard"): HintLabel {
  return HINTS[id].labels[device];
}

export type HintStatus = "active" | "done" | "skipped";
export type HintSource = "player" | "autopilot";

const MANUAL_HINTS: ReadonlySet<HintId> = new Set<HintId>(["pedals", "steering"]);

/** Only devices listed here may advance the lessons; labels exist for the rest. */
const PROGRESSION_DEVICES: Readonly<Record<HintDevice, boolean>> = {
  keyboard: true,
  touch: false,
  controller: false,
};

export function deviceCanProgress(device: HintDevice | null | undefined): device is HintDevice {
  return Boolean(device && PROGRESSION_DEVICES[device]);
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
export function hintForDriveMode(hint: HintId | null, autopilot: boolean): HintId | null {
  return hint && autopilot && MANUAL_HINTS.has(hint) ? null : hint;
}

export function visibleHint(hint: HintId | null, gate: HintGate): HintId | null {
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

function persist(storage: HintStorage | null, status: "done" | "skipped"): void {
  if (!storage) return;
  try {
    storage.setItem(HINT_STORAGE_KEY, JSON.stringify({ status }));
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
  private status: HintStatus;
  private snapshot: HintSnapshot;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly storage: HintStorage | null = defaultHintStorage()) {
    this.status = readStatus(storage);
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

  record(id: HintId, source: HintSource = "player"): boolean {
    if (this.status !== "active") return false;
    if (!HINT_ORDER.includes(id)) return false;
    if (source === "autopilot" && MANUAL_HINTS.has(id)) return false;
    if (this.done.has(id)) return false;
    this.done.add(id);
    if (HINT_ORDER.every((hint) => this.done.has(hint))) {
      this.status = "done";
      persist(this.storage, "done");
    }
    this.refresh();
    return true;
  }

  skip(): boolean {
    if (this.status !== "active") return false;
    this.status = "skipped";
    persist(this.storage, "skipped");
    this.refresh();
    return true;
  }

  replay(): boolean {
    const changed = this.status !== "active" || this.done.size > 0;
    this.done.clear();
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

export interface HintRouterSnapshot extends HintSnapshot {
  device: HintDevice | null;
}

/** Turns device input into lesson progress without letting non-keyboard input teach keyboard keys. */
export class DriveHintRouter {
  private device: HintDevice | null;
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

  setDevice(device: HintDevice | null): boolean {
    const next = deviceCanProgress(device) ? device : null;
    if (this.device === next) return false;
    this.device = next;
    this.refresh();
    return true;
  }

  keyDown(event: HintKeyEvent, gate: HintGate, autopilot = false): boolean {
    const id = hintForKey(event);
    if (!id || !MANUAL_HINTS.has(id)) return false;
    const source = autopilot && MANUAL_HINTS.has(id) ? "autopilot" : "player";
    return this.record(id, gate, source);
  }

  action(id: HintId, gate: HintGate, source: HintSource = "player"): boolean {
    return this.record(id, gate, source);
  }

  ignition(running: boolean, gate: HintGate): boolean {
    return running && this.record("ignition", gate, "player");
  }

  skip(): boolean {
    return Boolean(this.device) && this.machine.skip();
  }

  /** Restarts the lessons; a running engine counts as the ignition lesson straight away. */
  replay(running = false, gate?: HintGate): boolean {
    if (!this.device) return false;
    const changed = this.machine.replay();
    if (running && gate) this.ignition(true, gate);
    return changed;
  }

  private record(id: HintId, gate: HintGate, source: HintSource): boolean {
    if (!this.device || !guidanceReady(gate)) return false;
    return this.machine.record(id, source);
  }

  private makeSnapshot(): HintRouterSnapshot {
    const base = this.machine.getSnapshot();
    return { status: base.status, hint: this.device ? base.hint : null, device: this.device };
  }

  private refresh(): void {
    const next = this.makeSnapshot();
    if (next.status === this.snapshot.status && next.hint === this.snapshot.hint && next.device === this.snapshot.device) return;
    this.snapshot = next;
    this.listeners.forEach((listener) => listener());
  }
}
