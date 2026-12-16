import { describe, expect, it } from "vitest";
import { ShadowDirty } from "../lib/cruise/shadowDirty";

describe("ShadowDirty", () => {
  it("reports the first call, then only real changes", () => {
    const d = new ShadowDirty(3);
    expect(d.changed([1, 2, 3])).toBe(true);
    expect(d.changed([1, 2, 3])).toBe(false);
    expect(d.changed([1, 2, 4])).toBe(true);
    expect(d.changed([1, 2, 4])).toBe(false);
  });

  it("reports a change after reset", () => {
    const d = new ShadowDirty(1);
    d.changed([5]);
    d.reset();
    expect(d.changed([5])).toBe(true);
    expect(d.changed([5])).toBe(false);
  });
});
