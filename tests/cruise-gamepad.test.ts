import { RoadFeedback } from "../lib/cruise/roadFeel";
import { describe, expect, it } from "vitest";
import { createPadState, PAD, readPad, stickSteering } from "../lib/cruise/gamepad";
import { InputManager } from "../lib/input/InputManager";
import { CruiseScene } from "../components/cruise/scene";
import { DEFAULTS } from "../components/cruise/settings";

function pad() {
  return {
    index: 0, mapping: "standard" as GamepadMappingType, connected: true, axes: [0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 })),
  };
}

describe("cruise controller", () => {
  it("removes stick drift and rescales steering continuously to full lock", () => {
    for (const value of [-0.12, -0.01, 0, 0.12, NaN]) expect(stickSteering(value)).toBe(0);
    expect(stickSteering(0.56)).toBeCloseTo(0.5);
    expect(stickSteering(-0.56)).toBeCloseTo(-0.5);
    expect(stickSteering(1)).toBe(1);
    expect(stickSteering(-2)).toBe(-1);
  });

  it("maps standard analog triggers and steering into a reused state", () => {
    const p = pad();
    const state = createPadState();
    p.axes[0] = -0.56;
    p.buttons[7].value = 0.7;
    p.buttons[6].value = 0.35;
    readPad(p, state);
    expect(state.steer).toBeCloseTo(-0.5);
    expect(state.throttle).toBe(0.7);
    expect(state.brake).toBe(0.35);
    expect(state.active).toBe(true);
    readPad(p, state);
    expect(state.active).toBe(false);
    expect(state.pressed).toBe(0);
  });

  it("detects gradual stick movement without treating steady levels as new input", () => {
    const p = pad();
    const state = createPadState();
    let changes = 0;
    for (let i = 0; i < 100; i++) {
      p.axes[0] = 0.12 + i * 0.004;
      readPad(p, state);
      if (state.active) changes++;
    }
    expect(changes).toBeGreaterThan(10);
    readPad(p, state);
    expect(state.active).toBe(false);
  });

  it("fires shift, camera, recovery, ignition and menu actions only on press edges", () => {
    const p = pad();
    const state = createPadState();
    const actions = [PAD.up, PAD.down, PAD.camera, PAD.back, PAD.menu, PAD.ignition,
      PAD.north, PAD.south, PAD.west, PAD.east, PAD.handbrake];
    for (const action of actions) {
      const index = Math.log2(action);
      p.buttons[index].pressed = true;
      readPad(p, state);
      expect(state.pressed).toBe(action);
      expect(state.held & action).toBe(action);
      readPad(p, state);
      expect(state.pressed).toBe(0);
      p.buttons[index].pressed = false;
      readPad(p, state);
      expect(state.held).toBe(0);
    }
  });

  it("clears levels and edges on disconnect, missing frames and unsupported mappings", () => {
    const p = pad();
    const state = createPadState();
    p.buttons[7].value = 1;
    p.buttons[0].pressed = true;
    for (const mode of ["disconnected", "missing", "unmapped"]) {
      p.connected = true;
      p.mapping = "standard";
      readPad(p, state);
      if (mode === "disconnected") p.connected = false;
      if (mode === "unmapped") p.mapping = "";
      readPad(mode === "missing" ? null : p, state);
      expect(state).toEqual(createPadState());
    }
  });

  it("signals rough suspension travel and off-road surfaces for rumble", () => {
    const scene = Object.assign(Object.create(CruiseScene.prototype), {
      roadFeedback: new RoadFeedback(), body: { footing: { road: true } }, heave: { value: 0, velocity: 0.2 },
    });
    expect(scene.rumbleSurface).toBe(false);
    scene.roadFeedback.rumble = 0.5;
    expect(scene.rumbleSurface).toBe(true);
    scene.roadFeedback.rumble = 0;
    scene.heave.velocity = -0.8;
    expect(scene.rumbleSurface).toBe(true);
    scene.heave.velocity = 0;
    scene.body.footing.road = false;
    expect(scene.rumbleSurface).toBe(true);
  });

  it("shares analog pedals and handbrake with existing inputs without allocating levels", () => {
    const input = new InputManager({ ignition() {}, shiftUp() {}, shiftDown() {}, neutral() {} });
    const output = { throttle: 0, brake: 0, handbrake: false };
    input.setController(0.6, 0.25, true);
    input.apply(output, 0);
    expect(output).toEqual({ throttle: 0.6, brake: 0.25, handbrake: true });
    expect(input.levels(0)).toBe(input.levels(0));
    input.setTouchThrottle(0.8);
    input.setTouchBrake(true);
    input.apply(output, 0);
    expect(output).toEqual({ throttle: 0.8, brake: 1, handbrake: true });
    input.setTouchThrottle(0);
    input.setTouchBrake(false);
    input.setController(0, 0, false);
    input.apply(output, 0);
    expect(output).toEqual({ throttle: 0, brake: 0, handbrake: false });
    expect(DEFAULTS.controllerRumble).toBe(true);
  });
});
