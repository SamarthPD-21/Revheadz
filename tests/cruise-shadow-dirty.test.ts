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

  it("invalidates when fitted volume, caster or motion inputs change", () => {
    // layout mirrors scene shadow inputs: sun/camera/volume/caster/time/pose fields
    const base = [0, 10, 0, 0, 0, 0, 1024, 1, 1, 7, -48, 48, 48, -48, 1, 240, 0.1, 40, 0, 0, 5, 1, 0, 0, 0, 0, 0, 1, 1, 0.5];
    const d = new ShadowDirty(base.length);
    expect(d.changed(base)).toBe(true);
    expect(d.changed(base.slice())).toBe(false);

    const volume = base.slice(); volume[11] = 52; // fitted extent changed
    expect(d.changed(volume)).toBe(true);

    const caster = volume.slice(); caster[17] = 55; // caster prefix changed
    expect(d.changed(caster)).toBe(true);

    const moved = caster.slice(); moved[20] = 5.2; // car pose moved
    expect(d.changed(moved)).toBe(true);

    const windTime = moved.slice(); windTime[29] = 0.8; // wind/time deformation input
    expect(d.changed(windTime)).toBe(true);
    expect(d.changed(windTime.slice())).toBe(false);
  });
});
