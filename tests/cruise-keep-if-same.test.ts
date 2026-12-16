import { describe, expect, it } from "vitest";
import { keepIfSame } from "../lib/cruise/keepIfSame";

describe("keepIfSame", () => {
  it("keeps the previous object when nothing changed", () => {
    const prev = { m: 5, s: 2 };
    expect(keepIfSame({ m: 5, s: 2 })(prev)).toBe(prev);
  });
  it("takes the new object when any field differs", () => {
    const next = { m: 5, s: 3 };
    expect(keepIfSame(next)({ m: 5, s: 2 })).toBe(next);
  });
});
