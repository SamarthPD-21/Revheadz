import { describe, expect, it } from "vitest";
import { Barriers } from "../lib/cruise/barriers";
import { safeSpeedKmh } from "../lib/cruise/autopilot";
import { MAX_GRADE, MIN_RADIUS, STEP, rightOf, stretchAt, surfaceY } from "../lib/cruise/road";
import { Landscape, RoadDistance } from "../lib/cruise/terrain";
import { BRIDGE_GAP, bridgeAt, roadTerrainY } from "../lib/cruise/verge";

describe("cruise route profile", () => {
  it("bridges shallow water even when the gap is less than 4 m", () => {
    const p = { x: 0, y: 2.2, z: 0, heading: 0, curvature: 0, grade: 0, halfWidth: 4.2 };
    expect(bridgeAt(p, () => -0.1)).toBe(true);
    expect(bridgeAt(p, () => 1.5)).toBe(false);
  });

  it("bounds straight length, bend radius, gradient and curvature transitions across seeds", () => {
    for (let seed = 0; seed < 16; seed++) {
      const road = new Landscape(seed).road;
      let straight = 0, longest = 0, curvature = 0, grade = 0, change = 0;
      let previous = road.curvatureAt(0);
      for (let s = 0; s <= 72000; s += STEP) {
        const p = road.at(s);
        straight = Math.abs(p.curvature) < 1 / 2000 ? straight + STEP : 0;
        longest = Math.max(longest, straight);
        curvature = Math.max(curvature, Math.abs(p.curvature));
        grade = Math.max(grade, Math.abs(p.grade));
        change = Math.max(change, Math.abs(p.curvature - previous));
        previous = p.curvature;
      }
      expect(longest, `seed ${seed}`).toBeLessThanOrEqual(1200);
      expect(curvature).toBeLessThanOrEqual(1 / MIN_RADIUS);
      expect(curvature).toBeGreaterThan(1 / 125);
      expect(grade).toBeLessThanOrEqual(MAX_GRADE);
      expect(change).toBeLessThan(0.0007);
    }
  }, 60_000);

  it.each([1, 7, 21, 97])("climbs to a summit, descends and beds the switchbacks into a hillside for seed %s", (seed) => {
    const land = new Landscape(seed);
    const rails = new Barriers(land);
    const dist = new RoadDistance(land.road);
    const foot = land.road.at(4000), end = land.road.at(11000);
    let summit = -Infinity, summitS = 0, climbing = 0, descending = 0, hairpins = 0;
    let supported = 0, spans = 0;
    for (let s = 4600; s < 10400; s += 20) {
      const p = land.road.at(s);
      if (p.y > summit) { summit = p.y; summitS = s; }
      if (p.grade > 0.04) climbing++;
      if (p.grade < -0.04) descending++;
      if (Math.abs(p.curvature) > 1 / 125) {
        const advice = safeSpeedKmh([{ curvature: Math.abs(p.curvature), at: 0 }], 200);
        expect(advice).toBeGreaterThanOrEqual(50);
        expect(advice).toBeLessThan(75);
        hairpins++;
        const inside = p.curvature > 0 ? 1 : -1;
        expect(rails.has(s, inside === 1 ? -1 : 1)).toBe(true);
        expect(Math.abs(p.bank!)).toBeLessThanOrEqual(0.05);
        const bridge = bridgeAt(p, (x, z) => land.hills(x, z), (x, z) => land.supportHeight(x, z));
        dist.prepare(p.x - 40, p.z - 40, p.x + 40, p.z + 40, 80);
        const [rx, rz] = rightOf(p.heading);
        const ground = (d: number) => {
          const x = p.x + rx * d, z = p.z + rz * d;
          const [distance, y] = dist.query(x, z);
          return land.ground(x, z, distance, y, 4, dist.lastS, dist.lastD).y;
        };
        expect(ground(0)).toBeLessThan(p.y);
        if (bridge) {
          expect(rails.has(s, -1)).toBe(true);
          expect(rails.has(s, 1)).toBe(true);
          spans++;
        } else {
          expect(p.y - ground(0)).toBeLessThanOrEqual(BRIDGE_GAP + 1);
          supported++;
        }
      }
    }
    expect(summit - Math.max(foot.y, end.y)).toBeGreaterThan(100);
    expect(summitS).toBeGreaterThan(6500);
    expect(summitS).toBeLessThan(9000);
    expect(climbing).toBeGreaterThan(30);
    expect(descending).toBeGreaterThan(30);
    expect(hairpins).toBeGreaterThan(40);
    expect(supported).toBeGreaterThan(0);
    expect(supported + spans).toBe(hairpins);
    expect(stretchAt(2000)).toBe("country");
    expect(stretchAt(6000)).toBe("mountain");
    expect(stretchAt(12000)).toBe("valley");
    expect(stretchAt(16000)).toBe("country");
  }, 60_000);

  it("covers every natural terrain gap over 12 m with a bridge and rails on both sides", () => {
    let gaps = 0;
    for (const seed of [1, 7, 21, 42, 97]) {
      const land = new Landscape(seed);
      land.road.ensure(36000);
        const rails = new Barriers(land);
      for (let s = 0; s < 36000; s += 10) {
        const p = land.road.at(s);
        const bridge = bridgeAt(p, (x, z) => land.hills(x, z), (x, z) => land.supportHeight(x, z));
        for (const d of [-p.halfWidth!, 0, p.halfWidth!]) {
          const gap = surfaceY(p, d) - roadTerrainY(p, (x, z) => land.hills(x, z), d, (x, z) => land.supportHeight(x, z));
          if (gap > BRIDGE_GAP) {
            expect(bridge, `seed ${seed}, s ${s}, d ${d}, gap ${gap}`).toBe(true);
            expect(rails.has(s, -1)).toBe(true);
            expect(rails.has(s, 1)).toBe(true);
            gaps++;
          }
        }
      }
    }
    expect(gaps).toBeGreaterThan(100);
  }, 60_000);

  it("retains the same bends, elevations and districts with distant and reverse queries", () => {
    const a = new Landscape(37).road, b = new Landscape(37).road;
    a.ensure(55000);
    for (let s = 54000; s >= 0; s -= 113) expect(b.at(s)).toEqual(a.at(s));
  }, 60_000);
});
