import { surfaceGrip } from "../lib/cruise/handling";
import { describe, expect, it } from "vitest";
import { drivingSeason, SEASONS, winterGrip } from "../lib/cruise/seasons";
import { CruiseScene } from "../components/cruise/scene";
import { DEFAULTS } from "../components/cruise/settings";
import { treeGeometry } from "../components/cruise/trees";
import { chassisOf, tractionLimit } from "../lib/cruise/handling";
import { loadConfig } from "./helpers";

describe("Cruise seasons", () => {
  it("starts in summer and keeps the chosen season until cycling is enabled", () => {
    expect(DEFAULTS.season).toBe("summer");
    expect(DEFAULTS.seasonCycle).toBe(false);
    for (const season of SEASONS) expect(drivingSeason(season, 10000, false)).toBe(season);
    expect(drivingSeason("summer", 1799, true)).toBe("summer");
    expect(drivingSeason("summer", 1800, true)).toBe("autumn");
    expect(drivingSeason("winter", 1800, true)).toBe("spring");
    expect(drivingSeason("summer", 7200, true)).toBe("summer");
  });

  it("lowers grip on winter roads and loose snow, including icy patches", () => {
    for (const suitability of [0.2, 0.7, 1]) {
      for (const distance of [0, 40, 100, 450]) {
        expect(winterGrip(suitability, true, distance)).toBeLessThan(0.6);
        expect(winterGrip(suitability, false, distance)).toBeLessThan(0.6);
      }
    }
    expect(winterGrip(1, true, 40)).toBeGreaterThan(winterGrip(0.2, true, 40));
  });

  it("feeds snow through the live surface and loose-ground grip path", () => {
    const scene = Object.assign(Object.create(CruiseScene.prototype), {
      footing: { road: true, depth: 0, dry: 0.2 },
      chassis: { tyre: 1.1, offRoad: 0.7 }, atmo: { light: { wet: 0 } }, weather: { wet: 0 }, heave: { velocity: 0 }, prevV: 0,
      season: "summer", fx: 100, fz: 40, airborne: false,
    });
    const summer = scene.grip();
    scene.season = "winter";
    expect(scene.grip()).toBeLessThan(summer);
    expect(scene.ground().name).toBe("Packed snow / ice");
    scene.footing.road = false;
    expect(scene.ground().loose).toBe(true);
    expect(scene.grip()).toBeCloseTo(surfaceGrip(scene.chassis, winterGrip(0.7, false, 100, 40), true));
    scene.footing.depth = 0.4;
    expect(scene.ground().name).toBe("Water");
  });

  it("lets rally tyres and all-wheel drive retain more winter traction than slicks", () => {
    const rallyCar = loadConfig("boxer4_rally");
    const slickCar = loadConfig("ferrari_f2004");
    const rally = chassisOf(rallyCar, 4.4), slicks = chassisOf(slickCar, 4.4);
    const retained = (c: typeof rally) => winterGrip(c.offRoad, true, 100);
    expect(retained(rally)).toBeGreaterThan(retained(slicks));
    const awd = { ...rally, rearDrive: 0.6 }, rwd = { ...rally, rearDrive: 1 };
    expect(tractionLimit(awd, retained(awd), 0, 0, 0, 0)).toBeGreaterThan(tractionLimit(rwd, retained(rwd), 0, 0, 0, 0));
  });

  it("keeps full-size overlapping crowns on both roadside broadleaf varieties", () => {
    const g = treeGeometry("broad");
    for (const shape of ["position", "positionOther"]) {
      const p = g.getAttribute(shape), leaf = g.getAttribute("foliage");
      let area = 0, height = 0, left = Infinity, right = -Infinity;
      for (let i = 0; i < p.count; i++) {
        height = Math.max(height, p.getY(i));
        left = Math.min(left, p.getX(i)); right = Math.max(right, p.getX(i));
      }
      for (let i = 0; i < g.index!.count; i += 3) {
        const a = g.index!.getX(i), b = g.index!.getX(i + 1), c = g.index!.getX(i + 2);
        if (!leaf.getX(a)) continue;
        const ux = p.getX(b) - p.getX(a), uy = p.getY(b) - p.getY(a), uz = p.getZ(b) - p.getZ(a);
        const vx = p.getX(c) - p.getX(a), vy = p.getY(c) - p.getY(a), vz = p.getZ(c) - p.getZ(a);
        area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
      }
      expect(height).toBeGreaterThan(6.5);
      expect(right - left).toBeGreaterThan(6);
      expect(area).toBeGreaterThan(height * (right - left) * 2);
    }
    g.dispose();
  });

  it("shares topology across two near-tree shapes in a single instanced batch", () => {
    for (const kind of ["pine", "broad", "bush"] as const) {
      const g = treeGeometry(kind);
      expect(g.getAttribute("positionOther").count).toBe(g.getAttribute("position").count);
      expect(g.getAttribute("uvOther").count).toBe(g.getAttribute("uv").count);
      expect(g.getAttribute("foliage").count).toBe(g.getAttribute("position").count);
      expect(g.index!.count / 3).toBeLessThan(kind === "broad" ? 420 : 210);
      expect(Array.from(g.getAttribute("positionOther").array)).not.toEqual(Array.from(g.getAttribute("position").array));
      g.dispose();
    }
  });
});
