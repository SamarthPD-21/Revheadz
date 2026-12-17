import { describe, expect, it, vi } from "vitest";
import { InputManager } from "../lib/input/InputManager";
import type { SimInput } from "../lib/sim/types";

function setup(options?: ConstructorParameters<typeof InputManager>[1]) {
  const target = new EventTarget();
  const handlers = { ignition: vi.fn(), shiftUp: vi.fn(), shiftDown: vi.fn(), neutral: vi.fn() };
  const input = new InputManager(handlers, options);
  input.attach(target as unknown as Window);
  const out: SimInput = { throttle: 0, brake: 0 };
  const press = (type: "keydown" | "keyup", code: string, extra: object = {}) => {
    const e = Object.assign(new Event(type, { cancelable: true }), { code, repeat: false, ...extra });
    target.dispatchEvent(e);
    return e;
  };
  return { input, handlers, out, press, target };
}

describe("InputManager", () => {
  it("holds throttle and brake only while keys are down", () => {
    const { input, out, press } = setup();
    press("keydown", "KeyW");
    input.apply(out);
    expect(out.throttle).toBe(1);
    press("keyup", "KeyW");
    input.apply(out);
    expect(out.throttle).toBe(0);
    press("keydown", "ArrowDown");
    input.apply(out);
    expect(out.brake).toBe(1);
    press("keyup", "ArrowDown");
    input.apply(out);
    expect(out.brake).toBe(0);
  });

  it("maps E/Q/N/I to commands and ignores key repeat", () => {
    const { handlers, press } = setup();
    press("keydown", "KeyE");
    press("keydown", "KeyE", { repeat: true });
    press("keydown", "KeyQ");
    press("keydown", "KeyN");
    press("keydown", "KeyI");
    expect(handlers.shiftUp).toHaveBeenCalledTimes(1);
    expect(handlers.shiftDown).toHaveBeenCalledTimes(1);
    expect(handlers.neutral).toHaveBeenCalledTimes(1);
    expect(handlers.ignition).toHaveBeenCalledTimes(1);
  });

  it("space holds the handbrake only while the key is down", () => {
    const { input, out, press } = setup();
    press("keydown", "Space");
    input.apply(out);
    expect(out).toEqual({ throttle: 0, brake: 0, handbrake: true });
    press("keyup", "Space");
    input.apply(out);
    expect(out.handbrake).toBe(false);
  });

  it("blips for 160 ms without braking or extending the pulse on repeat", () => {
    const { input, out, press } = setup({ space: "blip" });
    const now = vi.spyOn(performance, "now").mockReturnValue(100);
    try {
      expect(press("keydown", "Space").defaultPrevented).toBe(true);
      input.apply(out, 100);
      expect(out).toEqual({ throttle: 0.65, brake: 0, handbrake: false });

      now.mockReturnValue(250);
      press("keydown", "Space", { repeat: true });
      input.apply(out, 259);
      expect(out.throttle).toBe(0.65);
      input.apply(out, 260);
      expect(out).toEqual({ throttle: 0, brake: 0, handbrake: false });

      press("keyup", "Space");
      now.mockReturnValue(400);
      press("keydown", "Space");
      press("keyup", "Space");
      input.apply(out, 401);
      expect(out).toEqual({ throttle: 0.65, brake: 0, handbrake: false });
    } finally {
      now.mockRestore();
    }
  });

  it("touch throttle maps position straight to 0-1 and clamps", () => {
    const { input, out } = setup();
    input.setTouchThrottle(0.5);
    input.apply(out);
    expect(out.throttle).toBe(0.5);
    input.setTouchThrottle(7);
    input.apply(out);
    expect(out.throttle).toBe(1);
    input.setTouchThrottle(-1);
    input.apply(out);
    expect(out.throttle).toBe(0);
  });

  it("clears everything on window blur and detach", () => {
    const { input, out, press, target } = setup();
    press("keydown", "KeyW");
    target.dispatchEvent(new Event("blur"));
    input.apply(out);
    expect(out.throttle).toBe(0);
    input.detach(target as unknown as Window);
    const e = press("keydown", "KeyW");
    input.apply(out);
    expect(out.throttle).toBe(0);
    expect(e.defaultPrevented).toBe(false);
  });

  it("combines controller pedals with keys and clears controller levels on blur and detach", () => {
    const { input, out, press, target } = setup();
    input.setController(0.4, 0.3, true);
    press("keydown", "KeyW");
    input.apply(out);
    expect(out).toEqual({ throttle: 1, brake: 0.3, handbrake: true });
    target.dispatchEvent(new Event("blur"));
    input.apply(out);
    expect(out).toEqual({ throttle: 0, brake: 0, handbrake: false });
    input.setController(0.5, 0.2, true);
    input.detach(target as unknown as Window);
    input.apply(out);
    expect(out).toEqual({ throttle: 0, brake: 0, handbrake: false });
  });

  it("does not hijack browser shortcuts", () => {
    const { handlers, press } = setup();
    const e = press("keydown", "KeyI", { ctrlKey: true });
    expect(handlers.ignition).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
  });
});

describe("the speed readout", () => {
  it("shows a magnitude whichever way the car rolls", async () => {
    const { speedLabel } = await import("../components/gaugeDraw");
    expect(speedLabel(0)).toBe(0);
    expect(speedLabel(42.4)).toBe(42);
    expect(speedLabel(-8.6)).toBe(9);
    expect(speedLabel(-0.4)).toBe(0);
  });
});

describe("the gear readout", () => {
  it("shows R once reverse is selected below neutral, N in neutral, and the number otherwise", async () => {
    const { gearLabel } = await import("../components/gaugeDraw");
    expect(gearLabel(-1)).toBe("R");
    expect(gearLabel(0)).toBe("N");
    expect(gearLabel(3)).toBe("3");
  });

  it("in Cruise, shifting down from N at a standstill selects reverse, and the gauge reads R", async () => {
    const { gearLabel } = await import("../components/gaugeDraw");
    const { Simulation } = await import("../lib/sim/Simulation");
    const { roadModel } = await import("../lib/cruise/specs");
    const { loadConfig, run, seeded } = await import("./helpers");
    const cfg = loadConfig("supra_mk4");
    const sim = new Simulation(cfg, seeded());
    sim.model = roadModel(cfg);
    sim.toggleIgnition();
    run(sim, 1.2);
    expect(gearLabel(sim.state.gear)).toBe("N");
    sim.shiftDown();
    run(sim, 0.5);
    expect(sim.state.gear).toBe(-1);
    expect(gearLabel(sim.state.gear)).toBe("R");
    // and back up through N into 1st
    sim.shiftUp();
    run(sim, 0.5);
    expect(gearLabel(sim.state.gear)).toBe("N");
  });
});
