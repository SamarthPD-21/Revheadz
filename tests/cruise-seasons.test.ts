import { roadPuddle, weatherAt } from "../lib/cruise/forecast";
import * as THREE from "three";
import { gripUnder, groundUnder, type GripConditions } from "../lib/cruise/grip";
import type { Footing } from "../lib/cruise/ground";
import { surfaceGrip } from "../lib/cruise/handling";
import { describe, expect, it } from "vitest";
import { drivingSeason, freshSnow, snowfallGrip, SEASONS, winterGrip } from "../lib/cruise/seasons";
import { Ambience } from "../components/cruise/ambience";
import { CruiseScene } from "../components/cruise/scene";
import { DEFAULTS } from "../components/cruise/settings";
import { treeGeometry } from "../components/cruise/trees";
import { chassisOf, tractionLimit } from "../lib/cruise/handling";
import { loadConfig } from "./helpers";

/** The surface and grip at (100, 40) for a car on decent road tyres. */
const chassis = { ...chassisOf(loadConfig("supra_mk4"), 4.5), tyre: 1.1, offRoad: 0.7 };
function under(footing: Footing, conditions: GripConditions) {
  const ground = groundUnder(footing, chassis, 100, 40, conditions, { name: "", mu: 0, loose: false });
  return { ...ground, grip: gripUnder(ground, footing, chassis, 100, 40, conditions, false, 0, 0) };
}
const onRoad = (): Footing => ({ y: 0, road: true, s: 0, d: 0, dry: 0.2, depth: 0 });

describe("Cruise seasons", () => {
  it("turns fixed and changing winter precipitation into dry snowfall", () => {
    for (const choice of ["rain", "changing"] as const) {
      for (let t = 0; t < 1500; t += 30) {
        const summer = weatherAt(choice, 42, t);
        const winter = weatherAt(choice, 42, t, "winter");
        expect(winter.snow).toBe(summer.rain);
        expect(winter.rain).toBe(0);
        expect(winter.wet).toBe(0);
        expect(winter.label).not.toContain("rain");
        expect(roadPuddle(winter.wet, 20, 60)).toBe(0);
        if (winter.snow) expect(winter.haze).toBeLessThan(summer.haze);
      }
    }
  });

  it("replaces the rain hiss and tyre spray with a quiet low hush", () => {
    const param = () => ({ target: -1, setTargetAtTime(value: number) { this.target = value; } });
    const rain = { gain: { gain: param() }, spray: { gain: param() } };
    const wind = { gain: { gain: param() }, filter: { frequency: param() } };
    const ambience = Object.assign(Object.create(Ambience.prototype), { ctx: { currentTime: 0 }, rain, wind, road: null });
    const tyres = { slide: 0, surface: "road" };
    const summer = weatherAt("rain", 42, 0);
    ambience.update(60, summer.rain, tyres, summer.wet);
    expect(rain.gain.gain.target).toBeGreaterThan(0);
    expect(rain.spray.gain.target).toBeGreaterThan(0);
    const windy = wind.filter.frequency.target;
    const winter = weatherAt("rain", 42, 0, "winter");
    ambience.update(60, winter.rain, tyres, winter.wet, winter.snow);
    expect(rain.gain.gain.target).toBe(0);
    expect(rain.spray.gain.target).toBe(0);
    expect(wind.filter.frequency.target).toBeLessThan(windy);
    expect(wind.gain.gain.target).toBeGreaterThan(0);
    expect(wind.gain.gain.target).toBeLessThan(0.1);
  });

  it("uses soft snow points instead of rain streaks, with slow drift", () => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(6), 3));
    const scene = Object.assign(Object.create(CruiseScene.prototype), {
      season: "winter", time: 1, camera: { position: new THREE.Vector3() },
      rainSeeds: new Float32Array([0.2, 0.3, 0.4]),
      rain: { geometry, visible: false, material: { opacity: 0 } },
      snow: { visible: false, material: { opacity: 0 } },
    });
    scene.updateRain(1, 30, 0);
    expect(scene.snow.visible).toBe(true);
    expect(scene.rain.visible).toBe(false);
    const first = Array.from(geometry.getAttribute("position").array);
    expect(first.slice(0, 3)).toEqual(first.slice(3, 6));
    scene.time += 0.1;
    scene.updateRain(1, 30, 0);
    const next = geometry.getAttribute("position");
    expect(first[1] - next.getY(0)).toBeCloseTo(0.072, 4);
    expect(first[0]).not.toBe(next.getX(0));
    scene.season = "summer";
    scene.updateRain(1, 30, 0);
    expect(scene.snow.visible).toBe(false);
    expect(scene.rain.visible).toBe(true);
    expect(next.getY(1) - next.getY(0)).toBeCloseTo(0.32);
    scene.updateRain(0, 0, 0);
    expect(scene.rain.visible).toBe(false);
    expect(scene.snow.visible).toBe(false);
    geometry.dispose();
  });

  it("accumulates fresh snow slowly and composes it with packed snow grip", () => {
    expect(freshSnow(0, 1, 1)).toBeLessThan(0.001);
    expect(freshSnow(0, 0, 600)).toBe(0);
    let cover = 0;
    for (let i = 0; i < 600; i++) cover = freshSnow(cover, 1, 1);
    expect(cover).toBe(0.18);
    expect(freshSnow(0, 1, 600)).toBe(cover);
    expect(snowfallGrip(0)).toBe(1);
    for (const road of [true, false]) {
      const packed = winterGrip(0.7, road, 100, 40);
      expect(packed * snowfallGrip(cover)).toBeLessThan(packed);
      expect(packed * snowfallGrip(cover)).toBeGreaterThan(packed * 0.9);
    }
    const winter = { wet: weatherAt("rain", 42, 600, "winter").wet, lightWet: 0, winter: true, snowCover: 0 };
    const packed = under(onRoad(), winter).grip;
    expect(under(onRoad(), { ...winter, snowCover: cover }).grip).toBeLessThan(packed);
  });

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
    const footing = onRoad();
    const conditions = { wet: 0, lightWet: 0, winter: false, snowCover: 0 };
    const summer = under(footing, conditions).grip;
    conditions.winter = true;
    expect(under(footing, conditions).grip).toBeLessThan(summer);
    expect(under(footing, conditions).name).toBe("Packed snow / ice");
    footing.road = false;
    expect(under(footing, conditions).loose).toBe(true);
    expect(under(footing, conditions).grip).toBeCloseTo(surfaceGrip(chassis, winterGrip(0.7, false, 100, 40), true));
    footing.depth = 0.4;
    expect(under(footing, conditions).name).toBe("Water");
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
    const decode = g.userData.meshDecode as { offset: [number, number, number]; scale: [number, number, number] } | undefined;
    const read = (attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, i: number, c: number) => {
      const raw = attr.getComponent(i, c);
      if (!decode) return raw;
      return decode.offset[c] + raw * decode.scale[c];
    };
    for (const shape of ["position", "positionOther"]) {
      const p = g.getAttribute(shape) as THREE.BufferAttribute, leaf = g.getAttribute("foliage");
      let area = 0, height = 0, left = Infinity, right = -Infinity;
      for (let i = 0; i < p.count; i++) {
        const y = read(p, i, 1), x = read(p, i, 0);
        height = Math.max(height, y);
        left = Math.min(left, x); right = Math.max(right, x);
      }
      for (let i = 0; i < g.index!.count; i += 3) {
        const a = g.index!.getX(i), b = g.index!.getX(i + 1), c = g.index!.getX(i + 2);
        if (!leaf.getX(a)) continue;
        const ax = read(p, a, 0), ay = read(p, a, 1), az = read(p, a, 2);
        const bx = read(p, b, 0), by = read(p, b, 1), bz = read(p, b, 2);
        const cx = read(p, c, 0), cy = read(p, c, 1), cz = read(p, c, 2);
        const ux = bx - ax, uy = by - ay, uz = bz - az;
        const vx = cx - ax, vy = cy - ay, vz = cz - az;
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
