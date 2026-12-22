import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DriveHintMachine,
  DriveHintRouter,
  HINT_KEY_CODES,
  HINT_ORDER,
  HINT_STORAGE_KEY,
  guidanceReady,
  hintForDriveMode,
  hintForKey,
  hintLabel,
  visibleHint,
  type HintDevice,
  type HintGate,
  type HintStorage,
} from "../components/cruise/driveHints";
import { DriveHintControls, DriveHints } from "../components/cruise/DriveHints";

function memoryStorage(initial: Record<string, string> = {}): HintStorage & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

function blockedStorage(): HintStorage {
  return {
    getItem: () => {
      throw new Error("storage blocked");
    },
    setItem: () => {
      throw new Error("storage blocked");
    },
    removeItem: () => {
      throw new Error("storage blocked");
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

describe("drive hint progression", () => {
  it("teaches each control in order and completes only after all have been used", () => {
    const storage = memoryStorage();
    const machine = new DriveHintMachine(storage);
    expect(machine.getSnapshot()).toEqual({ status: "active", hint: "ignition" });
    for (let i = 0; i < HINT_ORDER.length; i++) {
      const hint = HINT_ORDER[i];
      expect(machine.current()).toBe(hint);
      expect(machine.record(hint)).toBe(true);
      expect(machine.record(hint)).toBe(false);
      if (i < HINT_ORDER.length - 1) expect(machine.current()).toBe(HINT_ORDER[i + 1]);
    }
    expect(machine.getSnapshot()).toEqual({ status: "done", hint: null });
    expect(machine.record("camera")).toBe(false);
    expect(JSON.parse(storage.data.get(HINT_STORAGE_KEY) ?? "{}")).toEqual({ status: "done" });
  });

  it("remembers actions completed early and skips them when their turn comes", () => {
    const machine = new DriveHintMachine(memoryStorage());
    expect(machine.record("camera")).toBe(true);
    expect(machine.record("recovery")).toBe(true);
    expect(machine.current()).toBe("ignition");
    expect(machine.completed("camera")).toBe(true);
    expect(machine.completed("recovery")).toBe(true);
    machine.record("ignition");
    expect(machine.current()).toBe("pedals");
    machine.record("pedals");
    expect(machine.current()).toBe("steering");
    machine.record("steering");
    expect(machine.current()).toBe("pause");
    machine.record("pause");
    expect(machine.getSnapshot()).toEqual({ status: "done", hint: null });
  });

  it("completes once the initial lesson arrives after every other action", () => {
    const machine = new DriveHintMachine(memoryStorage());
    for (const hint of ["pedals", "steering", "camera", "recovery", "pause"] as const) machine.record(hint);
    expect(machine.current()).toBe("ignition");
    machine.record("ignition");
    expect(machine.getSnapshot()).toEqual({ status: "done", hint: null });
  });

  it("notifies subscribers only when the visible hint or status changes", () => {
    const machine = new DriveHintMachine(memoryStorage());
    const listener = vi.fn();
    const off = machine.subscribe(listener);
    machine.record("camera");
    expect(listener).not.toHaveBeenCalled();
    machine.record("ignition");
    expect(listener).toHaveBeenCalledTimes(1);
    machine.record("ignition");
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    machine.record("pedals");
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe("actual player input", () => {
  it("does not let autopilot complete the manual-input lessons", () => {
    const machine = new DriveHintMachine(memoryStorage());
    machine.record("ignition", "player");
    expect(machine.current()).toBe("pedals");
    expect(machine.record("pedals", "autopilot")).toBe(false);
    expect(machine.current()).toBe("pedals");
    expect(machine.record("steering", "autopilot")).toBe(false);
    expect(machine.completed("steering")).toBe(false);
    expect(machine.record("pedals", "player")).toBe(true);
    expect(machine.current()).toBe("steering");
    expect(machine.record("steering", "autopilot")).toBe(false);
    expect(machine.current()).toBe("steering");
    expect(machine.record("steering", "player")).toBe(true);
    expect(machine.current()).toBe("camera");
  });

  it("hides manual lessons while autopilot is on and resumes them when it is off", () => {
    const machine = new DriveHintMachine(memoryStorage());
    machine.record("ignition", "player");
    expect(machine.current()).toBe("pedals");
    expect(hintForDriveMode(machine.current(), true)).toBeNull();
    expect(hintForDriveMode(machine.current(), false)).toBe("pedals");
    machine.record("pedals", "player");
    expect(hintForDriveMode("steering", true)).toBeNull();
    expect(hintForDriveMode("steering", false)).toBe("steering");
    machine.record("steering", "player");
    expect(hintForDriveMode(machine.current(), true)).toBe("camera");
    expect(hintForDriveMode(null, true)).toBeNull();
  });

  it("accepts executed actions from any input source", () => {
    const machine = new DriveHintMachine(memoryStorage());
    for (const hint of ["ignition", "pedals", "steering", "camera", "recovery"] as const) machine.record(hint, "player");
    expect(machine.record("pause", "autopilot")).toBe(true);
    expect(machine.getSnapshot().status).toBe("done");
  });
});

describe("input routing", () => {
  const gate: HintGate = { loaded: true, paused: false, hidden: false, failed: false };

  function routed(device: HintDevice | null = "keyboard", storage = memoryStorage()) {
    const machine = new DriveHintMachine(storage);
    const router = new DriveHintRouter(machine, device);
    return { machine, router };
  }

  it("maps every lesson to real key codes and ignores repeats and modifiers", () => {
    expect(new Set(Object.values(HINT_KEY_CODES))).toEqual(new Set(HINT_ORDER));
    expect(hintForKey({ code: "KeyI" })).toBe("ignition");
    expect(hintForKey({ code: "KeyZ" })).toBeNull();
    expect(hintForKey({ code: "KeyI", repeat: true })).toBeNull();
    expect(hintForKey({ code: "KeyI", metaKey: true })).toBeNull();
    expect(hintForKey({ code: "KeyI", ctrlKey: true })).toBeNull();
    expect(hintForKey({ code: "KeyI", altKey: true })).toBeNull();
  });

  it("advances on driving keys and on executed actions only", () => {
    const { machine, router } = routed();
    expect(router.getSnapshot().hint).toBe("ignition");
    expect(router.ignition(true, gate)).toBe(true);
    expect(router.getSnapshot().hint).toBe("pedals");
    expect(router.keyDown({ code: "KeyW" }, gate)).toBe(true);
    expect(router.keyDown({ code: "KeyA" }, gate)).toBe(true);
    expect(router.getSnapshot().hint).toBe("camera");
    expect(router.action("camera", gate)).toBe(true);
    expect(router.action("recovery", gate)).toBe(true);
    expect(router.getSnapshot().hint).toBe("pause");
    expect(router.action("pause", gate)).toBe(true);
    expect(machine.getSnapshot().status).toBe("done");
    expect(router.getSnapshot()).toEqual({ status: "done", hint: null, device: "keyboard" });
    expect(hintForKey({ code: "KeyS" })).toBe("pedals");
    expect(hintForKey({ code: "KeyD" })).toBe("steering");
    expect(hintForKey({ code: "KeyO" })).toBe("pause");
  });

  it("gives no credit for keypresses whose action did not run", () => {
    const { machine, router } = routed();
    for (const code of ["KeyI", "KeyC", "KeyB", "KeyO", "Escape"]) expect(router.keyDown({ code }, gate)).toBe(false);
    expect(router.ignition(false, gate)).toBe(false);
    for (const id of ["ignition", "camera", "recovery", "pause"] as const) expect(machine.completed(id)).toBe(false);
    expect(router.getSnapshot().hint).toBe("ignition");
    expect(router.ignition(true, gate)).toBe(true);
    expect(router.getSnapshot().hint).toBe("pedals");
  });

  it("does not let routed autopilot input finish the manual lessons", () => {
    const { machine, router } = routed();
    expect(router.ignition(true, gate)).toBe(true);
    expect(router.keyDown({ code: "KeyW" }, gate, true)).toBe(false);
    expect(router.keyDown({ code: "KeyA" }, gate, true)).toBe(false);
    expect(machine.completed("pedals")).toBe(false);
    expect(machine.completed("steering")).toBe(false);
    expect(router.keyDown({ code: "KeyS" }, gate, false)).toBe(true);
    expect(router.keyDown({ code: "KeyD" }, gate, false)).toBe(true);
    expect(router.getSnapshot().hint).toBe("camera");
  });

  it("remembers early actions that were routed before their turn", () => {
    const { router } = routed();
    expect(router.action("camera", gate)).toBe(true);
    expect(router.action("recovery", gate)).toBe(true);
    expect(router.action("pause", gate)).toBe(true);
    expect(router.getSnapshot().hint).toBe("ignition");
    expect(router.ignition(true, gate)).toBe(true);
    expect(router.keyDown({ code: "KeyW" }, gate)).toBe(true);
    expect(router.keyDown({ code: "KeyA" }, gate)).toBe(true);
    expect(router.getSnapshot()).toEqual({ status: "done", hint: null, device: "keyboard" });
  });

  it("guides and progresses touch and controller players with their own controls", () => {
    for (const device of ["touch", "controller"] as const) {
      const { machine, router } = routed(device);
      expect(router.getSnapshot()).toEqual({ status: "active", hint: "ignition", device });
      expect(router.ignition(true, gate)).toBe(true);
      expect(router.action("pedals", gate)).toBe(true);
      expect(router.action("camera", gate)).toBe(true);
      expect(machine.completed("ignition")).toBe(true);
      expect(router.getSnapshot().hint).toBe("steering");
    }
  });

  it("holds all guidance and progress while no device is known", () => {
    const { machine, router } = routed(null);
    expect(router.getSnapshot()).toEqual({ status: "active", hint: null, device: null });
    expect(router.keyDown({ code: "KeyW" }, gate)).toBe(false);
    expect(router.action("camera", gate)).toBe(false);
    expect(router.ignition(true, gate)).toBe(false);
    expect(machine.getSnapshot()).toEqual({ status: "active", hint: "ignition" });
    expect(router.setDevice("keyboard")).toBe(true);
    expect(router.ignition(true, gate)).toBe(true);
  });

  it("keeps routing and finished lessons when another device takes over", () => {
    const { machine, router } = routed();
    expect(router.ignition(true, gate)).toBe(true);
    for (const [device, changed] of [["touch", true], ["touch", false], ["controller", true]] as const) {
      expect(router.setDevice(device)).toBe(changed);
      expect(router.getSnapshot().hint).toBe("pedals");
      expect(router.getSnapshot().device).toBe(device);
    }
    expect(machine.completed("ignition")).toBe(true);
    expect(router.action("pedals", gate)).toBe(true);
    expect(router.setDevice("keyboard")).toBe(true);
    expect(router.keyDown({ code: "KeyA" }, gate)).toBe(true);
    expect(router.getSnapshot().hint).toBe("camera");
  });

  it("blocks routed input while loading, paused, hidden or failed", () => {
    const { machine, router } = routed();
    for (const blocked of [
      { ...gate, loaded: false },
      { ...gate, paused: true },
      { ...gate, hidden: true },
      { ...gate, failed: true },
    ]) {
      expect(guidanceReady(blocked)).toBe(false);
      expect(router.ignition(true, blocked)).toBe(false);
    }
    expect(machine.completed("ignition")).toBe(false);
    expect(router.getSnapshot().hint).toBe("ignition");
    expect(router.ignition(true, gate)).toBe(true);
  });

  it("routes skip and replay through the same device gate", () => {
    const storage = memoryStorage();
    const { machine, router } = routed("keyboard", storage);
    expect(router.skip()).toBe(true);
    expect(router.getSnapshot()).toEqual({ status: "skipped", hint: null, device: "keyboard" });
    expect(router.setDevice(null)).toBe(true);
    expect(router.replay()).toBe(false);
    expect(router.skip()).toBe(false);
    expect(router.setDevice("keyboard")).toBe(true);
    expect(router.replay()).toBe(true);
    expect(router.getSnapshot()).toEqual({ status: "active", hint: "ignition", device: "keyboard" });
    expect(machine.completed("ignition")).toBe(false);
  });

  it("replay with the engine already running skips the ignition lesson at once", () => {
    const { machine, router } = routed("keyboard", memoryStorage());
    const open = { loaded: true, paused: false, hidden: false };
    router.ignition(true, open);
    expect(router.replay(true, open)).toBe(true);
    expect(machine.completed("ignition")).toBe(true);
    expect(router.getSnapshot().hint).toBe("pedals");
  });

  it("replay with the engine off still starts at ignition", () => {
    const { router } = routed("keyboard", memoryStorage());
    const open = { loaded: true, paused: false, hidden: false };
    router.ignition(true, open);
    router.replay(false, open);
    expect(router.getSnapshot().hint).toBe("ignition");
  });
});

describe("skip and replay", () => {
  it("skips immediately, remembers the dismissal, and ignores later actions", () => {
    const storage = memoryStorage();
    const machine = new DriveHintMachine(storage);
    machine.record("ignition");
    expect(machine.skip()).toBe(true);
    expect(machine.skip()).toBe(false);
    expect(machine.getSnapshot()).toEqual({ status: "skipped", hint: null });
    expect(machine.record("pedals")).toBe(false);
    expect(JSON.parse(storage.data.get(HINT_STORAGE_KEY) ?? "{}")).toEqual({ status: "skipped" });
    const next = new DriveHintMachine(storage);
    expect(next.getSnapshot()).toEqual({ status: "skipped", hint: null });
  });

  it("replays from the first hint after finishing and clears stored completion", () => {
    const storage = memoryStorage();
    const machine = new DriveHintMachine(storage);
    for (const hint of HINT_ORDER) machine.record(hint);
    expect(machine.getSnapshot().status).toBe("done");
    expect(machine.replay()).toBe(true);
    expect(machine.getSnapshot()).toEqual({ status: "active", hint: "ignition" });
    expect(storage.data.has(HINT_STORAGE_KEY)).toBe(false);
    expect(machine.completed("ignition")).toBe(false);
    expect(new DriveHintMachine(storage).getSnapshot()).toEqual({ status: "active", hint: "ignition" });
  });

  it("replays after dismissal and part way through without keeping early completions", () => {
    const storage = memoryStorage();
    const machine = new DriveHintMachine(storage);
    machine.skip();
    expect(machine.replay()).toBe(true);
    expect(machine.current()).toBe("ignition");
    machine.record("ignition");
    machine.record("camera");
    expect(machine.replay()).toBe(true);
    expect(machine.current()).toBe("ignition");
    expect(machine.completed("ignition")).toBe(false);
    expect(machine.completed("camera")).toBe(false);
    expect(machine.replay()).toBe(false);
  });
});

describe("persistence and unavailable storage", () => {
  it("keeps guidance absent on later visits after completion", () => {
    const storage = memoryStorage();
    const machine = new DriveHintMachine(storage);
    for (const hint of HINT_ORDER) machine.record(hint);
    const stored = storage.data.get(HINT_STORAGE_KEY);
    expect(JSON.parse(stored ?? "{}")).toEqual({ status: "done" });
    const later = new DriveHintMachine(storage);
    expect(later.getSnapshot()).toEqual({ status: "done", hint: null });
    expect(later.current()).toBeNull();
  });

  it("starts fresh when stored data is malformed or unknown", () => {
    for (const raw of ["{", "null", "[]", '{"status":"something"}', '{"status":123}']) {
      const machine = new DriveHintMachine(memoryStorage({ [HINT_STORAGE_KEY]: raw }));
      expect(machine.getSnapshot()).toEqual({ status: "active", hint: "ignition" });
    }
  });

  it("still progresses, skips, completes and replays when storage throws", () => {
    const storage = blockedStorage();
    const machine = new DriveHintMachine(storage);
    expect(machine.getSnapshot()).toEqual({ status: "active", hint: "ignition" });
    machine.record("ignition");
    expect(machine.current()).toBe("pedals");
    machine.skip();
    expect(machine.getSnapshot()).toEqual({ status: "skipped", hint: null });
    machine.replay();
    expect(machine.current()).toBe("ignition");
    for (const hint of HINT_ORDER) expect(machine.record(hint)).toBe(true);
    expect(machine.getSnapshot()).toEqual({ status: "done", hint: null });
    machine.replay();
    expect(machine.current()).toBe("ignition");
  });

  it("starts fresh when local storage is unavailable or blocked", () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("blocked");
      },
    });
    try {
      const machine = new DriveHintMachine();
      expect(machine.getSnapshot()).toEqual({ status: "active", hint: "ignition" });
      expect(machine.record("ignition")).toBe(true);
    } finally {
      if (original) Object.defineProperty(globalThis, "localStorage", original);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it("uses the global store when it is available", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    const machine = new DriveHintMachine();
    machine.skip();
    expect(JSON.parse(storage.data.get(HINT_STORAGE_KEY) ?? "{}")).toEqual({ status: "skipped" });
  });
});

describe("hint display", () => {
  it("waits for loading and hides under pause, hidden HUD and failure", () => {
    const gate = { loaded: true, paused: false, hidden: false, failed: false };
    expect(visibleHint("ignition", gate)).toBe("ignition");
    expect(visibleHint("ignition", { ...gate, loaded: false })).toBeNull();
    expect(visibleHint("ignition", { ...gate, paused: true })).toBeNull();
    expect(visibleHint("ignition", { ...gate, hidden: true })).toBeNull();
    expect(visibleHint("ignition", { ...gate, failed: true })).toBeNull();
    expect(visibleHint(null, gate)).toBeNull();
  });

  it("labels each hint for keyboard, touch and controller", () => {
    for (const hint of HINT_ORDER) {
      for (const device of ["keyboard", "touch", "controller"] as const) {
        const label = hintLabel(hint, device);
        expect(label.keys).toBeTruthy();
        expect(label.action).toBeTruthy();
      }
    }
    expect(hintLabel("ignition")).toEqual({ keys: "I", action: "Start the engine" });
    expect(hintLabel("pedals")).toEqual({ keys: "W / S", action: "Gas / brake" });
    expect(hintLabel("steering")).toEqual({ keys: "A / D", action: "Steer" });
    expect(hintLabel("camera")).toEqual({ keys: "C", action: "Change camera" });
    expect(hintLabel("recovery")).toEqual({ keys: "B", action: "Back to the road" });
    expect(hintLabel("pause")).toEqual({ keys: "O / Esc", action: "Pause" });
  });

  it("shows one discreet hint at a time and keeps it out of the way", () => {
    const html = renderToStaticMarkup(createElement(DriveHints, { hint: "camera", loaded: true, paused: false, hidden: false }));
    expect((html.match(/<aside/g) ?? []).length).toBe(1);
    expect(html).toContain('role="status"');
    expect(html).toContain("C");
    expect(html).toContain("Change camera");
    expect(html).not.toContain("Start the engine");
    expect(renderToStaticMarkup(createElement(DriveHints, { hint: "camera", loaded: true, paused: false, hidden: false, device: null }))).toBe("");

    for (const props of [
      { loaded: false, paused: false, hidden: false },
      { loaded: true, paused: true, hidden: false },
      { loaded: true, paused: false, hidden: true },
      { loaded: true, paused: false, hidden: false, failed: true },
    ]) {
      expect(renderToStaticMarkup(createElement(DriveHints, { hint: "camera", ...props }))).toBe("");
    }
  });

  it("renders ready-made touch and controller labels", () => {
    const touch = renderToStaticMarkup(createElement(DriveHints, { hint: "pedals", loaded: true, paused: false, hidden: false, device: "touch" }));
    expect(touch).toContain("Gas / Brake");
    expect(touch).toContain("Press a pedal");
    expect(touch).toContain('data-device="touch"');
    const controller = renderToStaticMarkup(createElement(DriveHints, { hint: "camera", loaded: true, paused: false, hidden: false, device: "controller" }));
    expect(controller).toContain("Y / Triangle");
  });

  it("offers immediate Skip and Replay controls inside the help disclosure", () => {
    const active = renderToStaticMarkup(createElement(DriveHintControls, { status: "active", onSkip: () => undefined, onReplay: () => undefined }));
    expect(active).toContain('aria-label="Driving hints"');
    expect(active).toContain(">Skip</button>");
    expect(active).toContain(">Replay</button>");
    expect(active).not.toContain("disabled");
    const skipped = renderToStaticMarkup(createElement(DriveHintControls, { status: "skipped", onSkip: () => undefined, onReplay: () => undefined }));
    expect(skipped).toContain("disabled");
    expect(skipped).toContain("Driving hints skipped");
    const done = renderToStaticMarkup(createElement(DriveHintControls, { status: "done", onSkip: () => undefined, onReplay: () => undefined }));
    expect(done).toContain("Driving hints complete");
  });

  it("wires Skip and Replay straight to the machine", () => {
    const storage = memoryStorage();
    const machine = new DriveHintMachine(storage);
    const element = DriveHintControls({ status: machine.getSnapshot().status, onSkip: () => machine.skip(), onReplay: () => machine.replay() });
    const children = element.props.children as unknown as [unknown, { props: { children: { props: { onClick: () => void } }[] } }];
    const actions = children[1];
    actions.props.children[0].props.onClick();
    expect(machine.getSnapshot()).toEqual({ status: "skipped", hint: null });
    actions.props.children[1].props.onClick();
    expect(machine.getSnapshot()).toEqual({ status: "active", hint: "ignition" });
  });
});
