import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { createPadState, PAD, readPad } from "../lib/cruise/gamepad";
import {
  DriveHintMachine,
  DriveHintRouter,
  HINT_ORDER,
  HINT_STORAGE_KEY,
  PAD_PEDAL_INTENT,
  SOFT_TIP_HOLDS,
  hintForDriveMode,
  hintLabel,
  padIntent,
  type HintDevice,
  type HintGate,
  type HintStorage,
} from "../components/cruise/driveHints";
import { DriveHints } from "../components/cruise/DriveHints";

const gate: HintGate = { loaded: true, paused: false, hidden: false, failed: false };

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

function routed(device: HintDevice | null, storage = memoryStorage()) {
  const machine = new DriveHintMachine(storage);
  const router = new DriveHintRouter(machine, device);
  return { machine, router, storage };
}

interface FakeButton { pressed: boolean; value: number; touched: boolean }

function fakePad(opts: { axes?: number[]; pressed?: number[]; lt?: number; rt?: number; connected?: boolean; mapping?: GamepadMappingType } = {}) {
  const buttons: FakeButton[] = Array.from({ length: 17 }, (_, i) => ({ pressed: Boolean(opts.pressed?.includes(i)), value: opts.pressed?.includes(i) ? 1 : 0, touched: false }));
  if (opts.lt !== undefined) buttons[6] = { pressed: opts.lt > 0.1, value: opts.lt, touched: false };
  if (opts.rt !== undefined) buttons[7] = { pressed: opts.rt > 0.1, value: opts.rt, touched: false };
  return {
    index: 0,
    mapping: opts.mapping ?? ("standard" as GamepadMappingType),
    connected: opts.connected ?? true,
    axes: opts.axes ?? [0, 0, 0, 0],
    buttons: buttons as unknown as readonly GamepadButton[],
  };
}

describe("touch lessons", () => {
  it("teaches Start, pedals, arrows, camera, return-to-road and Menu with touch labels", () => {
    expect(hintLabel("ignition", "touch").keys).toBe("Start");
    expect(hintLabel("pedals", "touch").keys).toBe("Gas / Brake");
    expect(hintLabel("steering", "touch").keys).toBe("Arrows");
    expect(hintLabel("steering", "touch", true).keys).toBe("Tilt");
    expect(hintLabel("camera", "touch").keys).toBe("Camera");
    expect(hintLabel("recovery", "touch").keys).toBe("Back to road");
    expect(hintLabel("pause", "touch").keys).toBe("Menu");
    expect(hintLabel("softSteer", "touch").keys).toBe("Slide down");
  });

  it("dismisses each touch prompt once its control is used, with the soft steering tip after the arrows", () => {
    const { machine, router } = routed("touch");
    expect(router.getSnapshot().hint).toBe("ignition");
    router.ignition(true, gate);
    expect(router.getSnapshot().hint).toBe("pedals");
    router.action("pedals", gate);
    expect(router.getSnapshot().hint).toBe("steering");
    router.action("steering", gate);
    expect(router.getSnapshot().hint).toBe("softSteer");
    expect(router.softSteer(0.95, gate)).toBe(false);
    expect(router.getSnapshot().hint).toBe("softSteer");
    expect(router.softSteer(0.6, gate)).toBe(true);
    expect(router.getSnapshot().hint).toBe("camera");
    router.action("camera", gate);
    expect(router.getSnapshot().hint).toBe("recovery");
    router.action("recovery", gate);
    expect(router.getSnapshot().hint).toBe("pause");
    router.action("pause", gate);
    expect(machine.getSnapshot()).toEqual({ status: "done", hint: null });
  });

  it("shows the soft steering tip only once, across visits", () => {
    const storage = memoryStorage();
    const first = routed("touch", storage);
    for (const id of ["ignition", "pedals", "steering"] as const) first.router.action(id, gate);
    expect(first.router.softSteer(0.5, gate)).toBe(true);
    expect(first.router.softSteer(0.5, gate)).toBe(false);
    expect(JSON.parse(storage.data.get(HINT_STORAGE_KEY) ?? "{}")).toEqual({ status: "active", tips: ["softSteer"] });
    const later = routed("touch", storage);
    expect(later.machine.tipDone("softSteer")).toBe(true);
    for (const id of ["ignition", "pedals", "steering"] as const) later.router.action(id, gate);
    expect(later.router.getSnapshot().hint).toBe("camera");
  });

  it("lets the soft steering tip step aside after a few holds without sliding", () => {
    const { router } = routed("touch");
    for (const id of ["ignition", "pedals", "steering"] as const) router.action(id, gate);
    for (let i = 1; i < SOFT_TIP_HOLDS; i++) {
      expect(router.steerReleased(gate)).toBe(false);
      expect(router.getSnapshot().hint).toBe("softSteer");
    }
    expect(router.steerReleased(gate)).toBe(true);
    expect(router.getSnapshot().hint).toBe("camera");
  });

  it("does not count arrow releases before the tip is showing, while paused or under autopilot", () => {
    const { router } = routed("touch");
    router.ignition(true, gate);
    for (let i = 0; i < SOFT_TIP_HOLDS + 2; i++) expect(router.steerReleased(gate)).toBe(false);
    router.action("pedals", gate);
    router.action("steering", gate);
    for (let i = 0; i < SOFT_TIP_HOLDS + 2; i++) {
      expect(router.steerReleased({ ...gate, paused: true })).toBe(false);
      expect(router.steerReleased(gate, true)).toBe(false);
    }
    expect(router.getSnapshot().hint).toBe("softSteer");
    expect(hintForDriveMode(router.getSnapshot().hint, true)).toBeNull();
  });

  it("teaches tilt instead of arrows when tilt steering is on, with no soft steering tip", () => {
    const { router } = routed("touch");
    expect(router.setTilt(true)).toBe(true);
    router.ignition(true, gate);
    router.action("pedals", gate);
    expect(router.getSnapshot().hint).toBe("steering");
    expect(router.tiltSteer(0.1, gate)).toBe(false);
    expect(router.tiltSteer(-0.2, gate)).toBe(false);
    expect(router.tiltSteer(0.5, { ...gate, hidden: true })).toBe(false);
    expect(router.tiltSteer(-0.5, gate)).toBe(true);
    expect(router.tiltSteer(-0.5, gate)).toBe(false);
    expect(router.getSnapshot().hint).toBe("camera");
    expect(router.softSteer(0.2, gate)).toBe(false);
    const html = renderToStaticMarkup(createElement(DriveHints, { hint: "steering", loaded: true, paused: false, hidden: false, device: "touch", tilt: true }));
    expect(html).toContain("Tilt");
    expect(html).toContain("Turn the phone to steer");
  });

  it("ignores tilt when it is off or another device is active", () => {
    const { machine, router } = routed("touch");
    expect(router.tiltSteer(0.9, gate)).toBe(false);
    router.setTilt(true);
    router.setDevice("controller");
    expect(router.tiltSteer(0.9, gate)).toBe(false);
    expect(machine.completed("steering")).toBe(false);
  });

  it("does not let autopilot finish the touch pedal or steering lessons", () => {
    const { machine, router } = routed("touch");
    router.ignition(true, gate);
    expect(router.action("pedals", gate, "autopilot")).toBe(false);
    expect(router.action("steering", gate, "autopilot")).toBe(false);
    router.setTilt(true);
    expect(router.tiltSteer(0.8, gate, true)).toBe(false);
    expect(machine.completed("pedals")).toBe(false);
    expect(machine.completed("steering")).toBe(false);
  });
});

describe("controller lessons", () => {
  it("labels each lesson with the button its PAD mapping uses", () => {
    expect(PAD.ignition).toBe(1 << 10);
    expect(hintLabel("ignition", "controller").keys).toBe("L3");
    expect(PAD.camera).toBe(1 << 3);
    expect(hintLabel("camera", "controller").keys).toBe("Y / Triangle");
    expect(PAD.back).toBe(1 << 8);
    expect(hintLabel("recovery", "controller").keys).toBe("Back / Select");
    expect(PAD.menu).toBe(1 << 9);
    expect(hintLabel("pause", "controller").keys).toBe("Start / Options");
    expect(hintLabel("pedals", "controller").keys).toBe("RT / LT");
    expect(hintLabel("steering", "controller").keys).toBe("Left stick");
  });

  it("switches to controller prompts on deliberate input and credits triggers and stick", () => {
    const { machine, router } = routed("keyboard");
    router.ignition(true, gate);
    const state = createPadState();
    readPad(fakePad({ rt: 0.8 }), state);
    expect(router.pad(state, gate)).toBe(true);
    expect(router.getSnapshot()).toEqual({ status: "active", hint: "steering", device: "controller" });
    readPad(fakePad({ axes: [-0.9, 0, 0, 0] }), state);
    expect(router.pad(state, gate)).toBe(true);
    expect(machine.completed("steering")).toBe(true);
    expect(router.getSnapshot().hint).toBe("camera");
  });

  it("credits the brake trigger as the pedal lesson too", () => {
    const { machine, router } = routed("controller");
    const state = createPadState();
    readPad(fakePad({ lt: 0.6 }), state);
    expect(router.pad(state, gate)).toBe(true);
    expect(machine.completed("pedals")).toBe(true);
  });

  it("ignores a connected but idle controller", () => {
    const { router } = routed("touch");
    const state = createPadState();
    for (let i = 0; i < 5; i++) {
      readPad(fakePad(), state);
      expect(padIntent(state)).toBe(false);
      expect(router.pad(state, gate)).toBe(false);
    }
    expect(router.getSnapshot().device).toBe("touch");
  });

  it("ignores stick drift and light trigger rest inside and just past the deadzone", () => {
    const { machine, router } = routed("keyboard");
    const state = createPadState();
    for (const axes of [[0.08, 0, 0, 0], [-0.11, 0.05, 0.1, -0.1], [0.2, 0, 0.2, 0.2], [-0.3, 0, 0, 0]]) {
      readPad(fakePad({ axes, lt: 0.05, rt: PAD_PEDAL_INTENT - 0.1 }), state);
      expect(padIntent(state)).toBe(false);
      expect(router.pad(state, gate)).toBe(false);
    }
    expect(router.getSnapshot().device).toBe("keyboard");
    expect(machine.completed("steering")).toBe(false);
    expect(machine.completed("pedals")).toBe(false);
  });

  it("switches on a fresh button press without crediting unrelated lessons", () => {
    const { machine, router } = routed("touch");
    const state = createPadState();
    readPad(fakePad({ pressed: [0] }), state);
    expect(router.pad(state, gate)).toBe(false);
    expect(router.getSnapshot().device).toBe("controller");
    expect(machine.getSnapshot().hint).toBe("ignition");
  });

  it("ignores non-standard pads", () => {
    const { router } = routed("keyboard");
    const state = createPadState();
    readPad(fakePad({ rt: 1, axes: [1, 0, 0, 0], mapping: "" as GamepadMappingType }), state);
    expect(router.pad(state, gate)).toBe(false);
    expect(router.getSnapshot().device).toBe("keyboard");
  });

  it("switches to controller prompts but holds progress while guidance is not ready", () => {
    const { machine, router } = routed("keyboard");
    const state = createPadState();
    readPad(fakePad({ rt: 1 }), state);
    expect(router.pad(state, { ...gate, loaded: false })).toBe(false);
    expect(router.getSnapshot().device).toBe("controller");
    expect(machine.completed("pedals")).toBe(false);
  });
});

describe("device switching", () => {
  it("updates the remaining prompts immediately and keeps completed steps", () => {
    const { router } = routed("keyboard");
    const seen: string[] = [];
    router.subscribe(() => {
      const snap = router.getSnapshot();
      seen.push(`${snap.device}:${snap.hint}`);
    });
    router.ignition(true, gate);
    router.setDevice("touch");
    router.action("pedals", gate);
    router.setDevice("controller");
    router.action("steering", gate);
    router.setDevice("keyboard");
    expect(seen).toEqual(["keyboard:pedals", "touch:pedals", "touch:steering", "controller:steering", "controller:camera", "keyboard:camera"]);
    const html = renderToStaticMarkup(createElement(DriveHints, { hint: router.getSnapshot().hint, loaded: true, paused: false, hidden: false, device: router.getSnapshot().device }));
    expect(html).toContain(">C<");
  });

  it("brings the soft steering tip in or out as touch comes and goes", () => {
    const { router } = routed("keyboard");
    for (const id of ["ignition", "pedals", "steering"] as const) router.action(id, gate);
    expect(router.getSnapshot().hint).toBe("camera");
    router.setDevice("touch");
    expect(router.getSnapshot().hint).toBe("softSteer");
    router.setDevice("controller");
    expect(router.getSnapshot().hint).toBe("camera");
    router.setDevice("touch");
    router.setTilt(true);
    expect(router.getSnapshot().hint).toBe("camera");
  });

  it("skip, replay and stored completion keep working from touch and controller", () => {
    for (const device of ["touch", "controller"] as const) {
      const storage = memoryStorage();
      const { router, machine } = routed(device, storage);
      expect(router.skip()).toBe(true);
      expect(JSON.parse(storage.data.get(HINT_STORAGE_KEY) ?? "{}")).toEqual({ status: "skipped" });
      expect(routed(device, storage).router.getSnapshot()).toEqual({ status: "skipped", hint: null, device });
      expect(router.replay(true, gate)).toBe(true);
      expect(router.getSnapshot().hint).toBe("pedals");
      for (const id of HINT_ORDER) router.action(id, gate);
      expect(machine.getSnapshot().status).toBe("done");
      expect(routed(device, storage).router.getSnapshot()).toEqual({ status: "done", hint: null, device });
    }
  });

  it("replay brings the soft steering tip back", () => {
    const storage = memoryStorage();
    const { router } = routed("touch", storage);
    for (const id of ["ignition", "pedals", "steering"] as const) router.action(id, gate);
    router.softSteer(0.4, gate);
    expect(router.replay()).toBe(true);
    expect(storage.data.has(HINT_STORAGE_KEY)).toBe(false);
    for (const id of ["ignition", "pedals", "steering"] as const) router.action(id, gate);
    expect(router.getSnapshot().hint).toBe("softSteer");
  });

  it("still reads completion stored before tips existed", () => {
    for (const status of ["done", "skipped"] as const) {
      const { router } = routed("touch", memoryStorage({ [HINT_STORAGE_KEY]: JSON.stringify({ status }) }));
      expect(router.getSnapshot()).toEqual({ status, hint: null, device: "touch" });
    }
    const odd = routed("touch", memoryStorage({ [HINT_STORAGE_KEY]: '{"status":"active","tips":"softSteer"}' }));
    expect(odd.machine.tipDone("softSteer")).toBe(false);
  });
});

describe("controller disconnection", () => {
  it("falls back to the resting device when the taught controller goes away", () => {
    const { machine, router } = routed("controller");
    router.ignition(true, gate);
    expect(router.deviceLost("controller", "touch")).toBe(true);
    expect(router.getSnapshot()).toEqual({ status: "active", hint: "pedals", device: "touch" });
    expect(machine.completed("ignition")).toBe(true);
  });

  it("leaves another device's prompts alone when an unused controller disconnects", () => {
    const { router } = routed("keyboard");
    expect(router.deviceLost("controller", "touch")).toBe(false);
    expect(router.getSnapshot().device).toBe("keyboard");
  });

  it("reads a disconnected pad as idle", () => {
    const { router } = routed("controller");
    const state = createPadState();
    readPad(fakePad({ rt: 1 }), state);
    readPad(fakePad({ rt: 1, connected: false }), state);
    expect(state.throttle).toBe(0);
    expect(router.pad(state, gate)).toBe(false);
    readPad(null, state);
    expect(router.pad(state, gate)).toBe(false);
  });
});

describe("placement and wiring", () => {
  const root = join(__dirname, "..");
  const css = readFileSync(join(root, "components/cruise/DriveHints.module.css"), "utf8");
  const view = readFileSync(join(root, "components/cruise/CruiseView.tsx"), "utf8");

  it("keeps the hint at the top, clear of the pedals, arrows, dash and recovery button, and never in the way of touches", () => {
    const rules = [...css.matchAll(/\.hint\s*\{([^}]*)\}/g)].map((m) => m[1]);
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) {
      expect(rule).not.toMatch(/\bbottom\s*:/);
      expect(rule).toMatch(/top\s*:\s*calc\(var\(--top-edge[^;]*var\(--hud-top/);
    }
    expect(rules[0]).toMatch(/pointer-events:\s*none/);
    expect(rules[0]).toMatch(/z-index:\s*12/);
  });

  it("credits touch pedals, arrows, tilt and controller input only from trusted input", () => {
    expect(view).toMatch(/cruise-pedal-row" onPointerDownCapture=\{\(e\) => \{\s*if \(e\.isTrusted[^}]*hintRouter\.action\("pedals"/);
    expect(view).toMatch(/if \(e\.isTrusted\) hintRouter\.action\("steering"/);
    expect(view).toMatch(/if \(e\.isTrusted\) hintRouter\.softSteer\(/);
    expect(view).toMatch(/hintRouter\.tiltSteer\(tiltSteerRef\.current/);
    expect(view).toMatch(/hintRouter\.pad\(state, hintGateRef\.current/);
    expect(view).toMatch(/if \(!e\?\.isTrusted\) return;/);
    expect(view).toMatch(/hintRouter\.deviceLost\("controller", restingDevice\(\)\)/);
  });
});
