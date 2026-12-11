import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ACCENTS, Flow, JOURNEY_KEY, advanceJourney, crossedMilestone, driveSummary, loadJourney, migrateJourney, newDrive, recordDrive, saveJourney, totalKm } from "../lib/cruise/journey";
import { landmarkFor, landmarkLabel, landmarkName, passLandmarks } from "../lib/cruise/landmarks";
import { Landscape } from "../lib/cruise/terrain";
import { JourneyScenery } from "../components/cruise/journeyScenery";
import { DriveSummary, JourneyPanel } from "../components/cruise/JourneyPanel";

describe("journey storage and distance milestones", () => {
  it("migrates every old car odometer without adding it twice", () => {
    const old = { coupe: 50, hatch: 12.5, broken: -1, invalid: "3" };
    const j = migrateJourney(null, old);
    expect(totalKm(j)).toBe(62.5);
    expect(j.version).toBe(1);
    expect(j.accent).toBe("original");
    expect(j.lastDrive).toBeNull();
    j.cars.coupe += 2;
    const restored = migrateJourney(JSON.parse(JSON.stringify(j)), old);
    expect(totalKm(restored)).toBe(64.5);
    expect(migrateJourney(restored, { coupe: 54 }).cars.coupe).toBe(54);
  });
  it("rejects malformed numbers, locked colours and malformed collections", () => {
    const j = migrateJourney({ cars: { a: Infinity, b: NaN }, longestKm: -4, bestFlow: "300", accent: "ice", places: { x: 45, y: "Lake" }, lastDrive: { car: "Car", metres: -1, seconds: null, places: [1, "Lake"] } });
    expect(totalKm(j)).toBe(0);
    expect(j.longestKm).toBe(0);
    expect(j.accent).toBe("original");
    expect(j.places).toEqual({ y: "Lake" });
    expect(j.lastDrive?.places).toEqual(["Lake"]);
    expect(migrateJourney({ bestFlow: 300, accent: "ice" }).accent).toBe("ice");
    expect(migrateJourney([]).version).toBe(1);
  });
  it("handles corrupt and blocked storage and round trips the versioned save", () => {
    const data = new Map([[JOURNEY_KEY, "{"], ["revheadz:odometer", '{"car":11}']]);
    const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
    const j = loadJourney(storage);
    expect(totalKm(j)).toBe(11);
    saveJourney(storage, j);
    expect(loadJourney(storage)).toEqual(j);
    expect(loadJourney({ getItem: () => { throw Error("blocked"); } })).toEqual(migrateJourney(null));
    expect(() => saveJourney({ setItem: () => { throw Error("full"); } }, j)).not.toThrow();
  });
  it("awards exact milestone crossings once, including large distance jumps", () => {
    for (const km of [10, 50, 100, 500, 1000]) {
      expect(crossedMilestone(km - 0.001, km)).toBe(km);
      expect(crossedMilestone(km, km + 0.001)).toBe(0);
    }
    expect(crossedMilestone(0, 1000)).toBe(1000);
    expect(crossedMilestone(12, 3)).toBe(0);
  });
  it("adds moving distance per car including reverse, without counting stationary or paused time", () => {
    const j = migrateJourney(null, { coupe: 10, hatch: 4 });
    const d = newDrive("Coupe");
    advanceJourney(j, d, "coupe", 72, 100);
    advanceJourney(j, d, "coupe", -36, 100);
    advanceJourney(j, d, "coupe", 0, 100);
    advanceJourney(j, d, "coupe", 80, 0);
    advanceJourney(j, d, "coupe", NaN, 1);
    expect(d.metres).toBe(3000);
    expect(d.seconds).toBe(200);
    expect(d.topKmh).toBe(72);
    expect(j.cars).toEqual({ coupe: 13, hatch: 4 });
    expect(totalKm(j)).toBe(17);
  });
  it("keeps the longest single drive and best streak across cars and repeat saves", () => {
    const j = migrateJourney(null);
    const d = newDrive("Coupe");
    d.metres = 6000; d.seconds = 300; d.topKmh = 90; d.bestFlow = 65;
    recordDrive(j, d); recordDrive(j, d);
    expect(j.longestKm).toBe(6);
    recordDrive(j, newDrive("Hatch"));
    expect(j.longestKm).toBe(6);
    expect(j.bestFlow).toBe(65);
    expect(j.lastDrive).toBe(d);
    expect(driveSummary(d)).toContain("avg 72 km/h");
  });
});

describe("gentle flow", () => {
  it("grows at a steady advised pace and unlocks cosmetics at 60, 180 and 300 seconds", () => {
    const f = new Flow();
    for (let i = 0; i < 3010; i++) f.step(0.1, 70, 90, 0.1, true, false);
    expect(f.value).toBe(1);
    expect(f.best).toBeGreaterThan(300);
    expect(ACCENTS.filter((a) => f.best >= a.seconds)).toHaveLength(4);
  });
  it("cannot grow while parked, speeding, reversing, off road or in autopilot", () => {
    for (const [speed, safe] of [[0, true], [120, true], [-60, true], [60, false]] as const) {
      const f = new Flow();
      for (let i = 0; i < 1000; i++) f.step(0.1, speed, 90, 0, safe, false);
      expect(f.best).toBe(0);
    }
  });
  it("rejects abrupt steering and speed changes and keeps earned best flow after a crash", () => {
    const f = new Flow();
    for (let i = 0; i < 700; i++) f.step(0.1, 60, 80, 0, true, false);
    const best = f.best;
    f.step(0.1, 90, 80, 1, true, true);
    expect(f.streak).toBe(0);
    expect(f.best).toBe(best);
    const g = new Flow();
    for (let i = 0; i < 200; i++) g.step(0.1, i % 2 ? 65 : 75, 90, i % 2 ? -1 : 1, true, false);
    expect(g.best).toBe(0);
    g.step(10, 60, 90, 0, true, false);
    expect(g.best).toBe(0);
  });
  it("gives small corrections a grace period and starts a new streak after stopping", () => {
    const f = new Flow();
    for (let i = 0; i < 700; i++) f.step(0.1, 60, 80, 0, true, false);
    f.step(0.1, 60, 80, 0.5, true, false);
    expect(f.streak).toBeGreaterThan(60);
    const best = f.best;
    for (let i = 0; i < 40; i++) f.step(0.1, 0, 80, 0, true, false);
    expect(f.streak).toBe(0);
    expect(f.best).toBe(best);
  });
  it("has the same result at 30, 60 and 120 fps", () => {
    const results = [30, 60, 120].map((fps) => {
      const f = new Flow();
      for (let i = 0; i < fps * 65; i++) f.step(1 / fps, 60, 80, 0, true, false);
      return f.best;
    });
    expect(Math.max(...results) - Math.min(...results)).toBeLessThan(0.04);
  });
});

describe("seeded places", () => {
  it("names places deterministically and varies names by seed, index and kind", () => {
    expect(landmarkName(42, 4, "Summit")).toBe(landmarkName(42, 4, "Summit"));
    expect(landmarkName(42, 4, "Summit")).not.toBe(landmarkName(43, 4, "Summit"));
    expect(landmarkName(42, 4, "Summit")).not.toBe(landmarkName(42, 5, "Summit"));
    expect(landmarkName(42, 4, "Summit")).toMatch(/^Col de /);
  });
  it("collects crossings once, counts revisited places in a new drive, and excludes teleports and off-road passes", () => {
    const j = migrateJourney(null);
    const d = newDrive("Car");
    const place = { id: "42:1", s: 2000, kind: "Lake" as const, name: "Lac de Avel", elevation: 4, x: 0, z: 0, heading: 0 };
    expect(passLandmarks(j, d, [place], 1990, 2010, false)).toBeNull();
    expect(passLandmarks(j, d, [place], 1800, 2010, true)).toBeNull();
    expect(passLandmarks(j, d, [place], 2010, 1990, true)).toBeNull();
    expect(Object.keys(j.places)).toHaveLength(0);
    expect(passLandmarks(j, d, [place], 1990, 2010, true)).toBe(place);
    expect(passLandmarks(j, d, [place], 1990, 2010, true)).toBeNull();
    expect(d.places).toHaveLength(1);
    const second = newDrive("Car");
    expect(passLandmarks(j, second, [place], 1990, 2010, true)).toBeNull();
    expect(second.places).toHaveLength(1);
    expect(Object.keys(j.places)).toHaveLength(1);
    const namesake = { ...place, id: "42:2", s: 2100 };
    expect(passLandmarks(j, d, [namesake], 2090, 2110, true)).toBe(namesake);
    expect(d.places).toHaveLength(2);
  });
  it("anchors places to road geometry and reuses village meshes across updates", () => {
    const land = new Landscape(42);
    const first = landmarkFor(land, 4);
    expect(first).toEqual(landmarkFor(new Landscape(42), 4));
    land.road.ensure(45000);
    expect(landmarkFor(land, 4)).toEqual(first);
    expect(first.kind).toBe("Summit");
    expect(first.elevation).toBe(Math.round(land.road.at(first.s).y));
    expect(first.s).toBeGreaterThanOrEqual(7200);
    expect(first.s).toBeLessThan(9000);
    expect(landmarkLabel(first)).toContain(" m");
    const scenery = new JourneyScenery(land);
    let village = landmarkFor(land, 9);
    for (let index = 19; village.kind !== "Village" && index < 100; index += 10) village = landmarkFor(land, index);
    expect(village.kind).toBe("Village");
    const blockStart = Math.floor(village.s / 1800) * 1800;
    scenery.update(blockStart);
    const meshes = [...scenery.group.children];
    expect((scenery.group.children[0] as { count?: number }).count).toBeGreaterThan(0);
    const places = scenery.landmarks;
    scenery.update(blockStart + 100);
    expect(scenery.landmarks).toBe(places);
    scenery.update(blockStart + 1800);
    expect(scenery.group.children).toEqual(meshes);
    expect(scenery.landmarks.some((p) => p.kind === "Village")).toBe(true);
    scenery.dispose();
  }, 60_000);
});

it("renders journey collection, locked rewards, drive details and sharing", () => {
  const j = migrateJourney({ cars: { car: 50 }, places: { "42:4": "Summit · Col de Avel · 300 m" } });
  const d = newDrive("Coupe"); d.metres = 6000; d.seconds = 300; d.topKmh = 90; d.bestFlow = 65;
  const html = renderToStaticMarkup(createElement(JourneyPanel, { journey: j, drive: d, carId: "car", onAccent: () => undefined }));
  expect(html).toContain("Collected places");
  expect(html).toContain("Sage");
  expect(html).toContain("300s flow");
  expect(html).toContain("50 km");
  const summary = renderToStaticMarkup(createElement(DriveSummary, { drive: d, onLeave: () => undefined }));
  for (const label of ["6.0", "0h 5m", "72", "90", "65", "Share", "Continue leaving"]) expect(summary).toContain(label);
});
