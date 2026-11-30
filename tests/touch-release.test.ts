import { describe, expect, it, vi } from "vitest";
import { InputManager } from "../lib/input/InputManager";
import { NO_STEER, steerFrom, steerHold } from "../components/cruise/touchSteer";

describe("phone controls let go when they should", () => {
  it("a pedal held when the phone is locked or switched away is released", () => {
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
    const target = Object.assign(new EventTarget(), { document: doc });
    const input = new InputManager({ ignition: vi.fn(), shiftUp: vi.fn(), shiftDown: vi.fn(), neutral: vi.fn() });
    input.attach(target as unknown as Window);
    input.setTouchThrottle(1);
    input.setTouchBrake(true);

    doc.dispatchEvent(new Event("visibilitychange"));
    expect(input.levels().throttle).toBe(1); // still on screen: nothing changes

    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(input.levels()).toMatchObject({ throttle: 0, brake: 0 });
    input.detach(target as unknown as Window);
  });

  it("letting go of one steering pad leaves the other one steering", () => {
    let held = steerHold(NO_STEER, -1, true);
    expect(steerFrom(held)).toBe(-1);
    held = steerHold(held, 1, true);
    expect(steerFrom(held)).toBe(0);
    held = steerHold(held, 1, false);
    expect(steerFrom(held)).toBe(-1);
    held = steerHold(held, -1, false);
    expect(steerFrom(held)).toBe(0);
  });
});
