import { describe, expect, it } from "vitest";
import { Barriers, CELL } from "../lib/cruise/barriers";
import { rightOf } from "../lib/cruise/road";
import { bridgeAt } from "../lib/cruise/verge";
import { Landscape } from "../lib/cruise/terrain";

describe("guardrails", () => {
  const land = new Landscape(4242);
  const rails = new Barriers(land);
  const cells = 1500; // 15 km
  let bends = 0, bendsRailed = 0, straights = 0, straightsRailed = 0, open = 0, longestOpen = 0;
  let run = 0;
  for (let c = 0; c < cells; c++) {
    const v = rails.cell(c);
    const k = Math.abs(land.road.curvatureAt(c * CELL + CELL / 2));
    const outside = land.road.curvatureAt(c * CELL + CELL / 2) > 0 ? 1 : 2;
    if (k > 1 / 300) {
      bends++;
      if (v & outside) bendsRailed++;
    } else if (k < 1 / 1500 && [-60, -30, 30, 60].every((a) => Math.abs(land.road.curvatureAt(c * CELL + CELL / 2 + a)) < 1 / 1500)) {
      // a straight, well clear of the bends either end
      const p = land.road.at(c * CELL + CELL / 2);
      const [rx, rz] = rightOf(p.heading);
      const safe = [-1, 1].every((side) => land.hills(p.x + rx * side * (p.halfWidth! + 14), p.z + rz * side * (p.halfWidth! + 14)) >= p.y - 4);
      if (safe && !bridgeAt(p, (x, z) => land.hills(x, z), (x, z) => land.supportHeight(x, z))) {
        straights++;
        if (v) straightsRailed++;
      }
    }
    if (v === 0) {
      open++;
      longestOpen = Math.max(longestOpen, ++run);
    } else run = 0;
  }

  it("rails the outside of most bends", () => {
    expect(bends).toBeGreaterThan(20);
    expect(bendsRailed / bends).toBeGreaterThan(0.85);
  });

  it("leaves safe straights open between the protected mountain bends", () => {
    expect(straights).toBeGreaterThan(5);
    expect(straightsRailed / straights).toBeLessThan(0.5);
    expect(open * CELL).toBeGreaterThan(1000);
    expect(longestOpen * CELL).toBeGreaterThan(100);
  });

  it("is the same rail every time for the same road", () => {
    const again = new Barriers(new Landscape(4242));
    for (let c = 0; c < 300; c++) expect(again.cell(c)).toBe(rails.cell(c));
  });

  it("never leaves a stub: every run is at least 40 m", () => {
    for (const bit of [1, 2]) {
      let run = 0;
      for (let c = 0; c < cells; c++) {
        if (rails.cell(c) & bit) run++;
        else {
          if (run && c - run > 5) expect(run).toBeGreaterThanOrEqual(4);
          run = 0;
        }
      }
    }
  });
});
