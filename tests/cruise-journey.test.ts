import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ACCENTS, Flow, JOURNEY_KEY, ODOMETER_KEY, advanceJourney, crossedMilestone, driveSummary, journeySlot, loadJourney, migrateJourney, newDrive, recordDrive, saveJourney, totalKm } from "../lib/cruise/journey";
import { readSlot, saveFailure, slotKey, type SaveStorage } from "../lib/save/store";
import { JourneyAnnouncements, approachingLandmark, landmarkFor, landmarkLabel, landmarkName, passLandmarks } from "../lib/cruise/landmarks";
import { Landscape } from "../lib/cruise/terrain";
import { JourneyScenery } from "../components/cruise/journeyScenery";
import { DriveSummary, JourneyPanel } from "../components/cruise/JourneyPanel";

function memory(entries: Record<string, string> = {}) {
  const data = new Map(Object.entries(entries));
  const storage: SaveStorage = {
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => { data.set(k, v); },
    removeItem: (k) => { data.delete(k); },
  };
  return { data, storage };
}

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
    const { storage } = memory({ [JOURNEY_KEY]: "{", [ODOMETER_KEY]: '{"car":11}' });
    const j = loadJourney(storage);
    expect(totalKm(j)).toBe(11);
    expect(saveJourney(storage, j)).toEqual({ ok: true });
    expect(loadJourney(storage)).toEqual(j);
    const refuse = () => { throw Error("blocked"); };
    const blocked = { getItem: refuse, setItem: refuse, removeItem: refuse };
    expect(loadJourney(blocked)).toEqual(migrateJourney(null));
    expect(saveJourney(blocked, j)).toEqual({ ok: false, reason: "blocked" });
  });
  it.each([
    ["larger", 60, 60],
    ["smaller", 40, 50],
  ])("keeps the larger distance when the old odometer is %s, and leaves the old keys alone", (_, odometer, expected) => {
    const old = {
      [JOURNEY_KEY]: JSON.stringify({ version: 1, cars: { coupe: 50, hatch: 4 }, longestKm: 9, places: { "42:1": "Lake" }, bestFlow: 70, accent: "sage", lastDrive: null }),
      [ODOMETER_KEY]: JSON.stringify({ coupe: odometer, van: 3 }),
    };
    const { data, storage } = memory(old);
    const j = loadJourney(storage);
    expect(j.cars).toEqual({ coupe: expected, hatch: 4, van: 3 });
    expect(totalKm(j)).toBe(expected + 7);
    expect(j).toMatchObject({ longestKm: 9, places: { "42:1": "Lake" }, bestFlow: 70, accent: "sage" });
    expect(saveJourney(storage, j)).toEqual({ ok: true });
    expect(readSlot(journeySlot, storage)).toEqual({ value: j, status: "ok" });
    for (const [key, text] of Object.entries(old)) expect(data.get(key)).toBe(text);
  });
  it("carries over an odometer that has no journey", () => {
    const { storage } = memory({ [ODOMETER_KEY]: '{"coupe":12.5,"broken":"3"}' });
    expect(readSlot(journeySlot, storage).status).toBe("legacy");
    expect(loadJourney(storage).cars).toEqual({ coupe: 12.5, broken: 0 });
    expect(readSlot(journeySlot, memory().storage).status).toBe("missing");
  });
  it("reports a full storage without throwing, and clears the report once saving works", () => {
    const { data, storage } = memory({ [ODOMETER_KEY]: '{"coupe":12}' });
    const full = { ...storage, setItem: () => { throw Object.assign(new Error("full"), { name: "QuotaExceededError" }); } };
    const j = loadJourney(full);
    expect(saveJourney(full, j)).toEqual({ ok: false, reason: "full" });
    expect(saveFailure()).toEqual({ slot: "journey", reason: "full" });
    expect(data.has(slotKey(journeySlot))).toBe(false);
    expect(j.cars).toEqual({ coupe: 12 });
    expect(saveJourney(storage, j)).toEqual({ ok: true });
    expect(saveFailure()).toBeNull();
  });
  it("does not change the distance when saved twice", () => {
    const { data, storage } = memory({ [JOURNEY_KEY]: '{"cars":{"coupe":50}}', [ODOMETER_KEY]: '{"coupe":60}' });
    const j = loadJourney(storage);
    j.cars.coupe += 2;
    saveJourney(storage, j);
    const first = data.get(slotKey(journeySlot));
    saveJourney(storage, j);
    expect(data.get(slotKey(journeySlot))).toBe(first);
    saveJourney(storage, loadJourney(storage));
    expect(loadJourney(storage).cars).toEqual({ coupe: 62 });
  });
  it("keeps the distance another tab added to a different car", () => {
    const { storage } = memory({ [ODOMETER_KEY]: '{"coupe":10,"hatch":5}' });
    const here = loadJourney(storage), there = loadJourney(storage);
    there.cars.hatch = 8;
    saveJourney(storage, there);
    here.cars.coupe = 11;
    saveJourney(storage, here);
    expect(loadJourney(storage).cars).toEqual({ coupe: 11, hatch: 8 });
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
  it("highlights the marker only on a forward approach within 120 metres", () => {
    expect(approachingLandmark(121, true)).toBe(false);
    expect(approachingLandmark(120, true)).toBe(true);
    expect(approachingLandmark(1, true)).toBe(true);
    expect(approachingLandmark(0, true)).toBe(false);
    expect(approachingLandmark(30, false)).toBe(false);
  });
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
    expect(passLandmarks(j, d, [place], 1990, 2010, true, true)).toBeNull();
    expect(passLandmarks(j, d, [place], 2010, 2011, true)).toBeNull();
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

describe("discovery announcements", () => {
  it("deduplicates pending and active items and clears the sequence on reset", () => {
    const present = vi.fn<(text: string | null) => void>();
    const queue = new JourneyAnnouncements(present);
    queue.enqueue("Lake · Lac de Avel", true);
    queue.enqueue("Lake · Lac de Avel", true);
    queue.update(0, false);
    queue.enqueue("Lake · Lac de Avel", true);
    queue.enqueue("10 km");
    queue.enqueue("10 km");
    expect(present.mock.calls).toEqual([["Lake · Lac de Avel"]]);
    queue.reset();
    expect(present.mock.lastCall).toEqual([null]);
    queue.update(1000, false);
    expect(present).toHaveBeenCalledTimes(2);
  });

  it("presents simultaneous discoveries, milestones and colours once, with a hold and gap", () => {
    let now = 0;
    const present = vi.fn<(text: string | null) => void>();
    const queue = new JourneyAnnouncements(present);
    const tick = () => queue.update(now, false);
    queue.enqueue("Lake · Lac de Avel", true);
    tick();
    queue.enqueue("10 km of open road · Journey milestone");
    queue.enqueue("Sage · A new HUD colour in Journey");
    for (now = 16; now < 3660; now += 16) tick();
    expect(present.mock.calls).toEqual([["Lake · Lac de Avel"]]);
    now = 3660;
    tick();
    expect(present.mock.lastCall).toEqual([null]);
    now = 4679;
    tick();
    expect(present).toHaveBeenCalledTimes(2);
    now = 4680;
    tick();
    now = 8340;
    tick();
    now = 9360;
    tick();
    now = 13020;
    tick();
    now = 20000;
    tick();
    expect(present.mock.calls).toEqual([
      ["Lake · Lac de Avel"], [null],
      ["10 km of open road · Journey milestone"], [null],
      ["Sage · A new HUD colour in Journey"], [null],
    ]);
  });

  it("holds pending events during overlays and gives discoveries the two pending slots", () => {
    const present = vi.fn<(text: string | null) => void>();
    const queue = new JourneyAnnouncements(present);
    const journey = migrateJourney(null);
    const drive = newDrive("Car");
    const place = { id: "42:1", s: 2000, kind: "Lake" as const, name: "Lac de Avel", elevation: 4, x: 0, z: 0, heading: 0 };
    queue.enqueue("Sage");
    queue.update(0, false);
    queue.enqueue("10 km");
    queue.enqueue("Golden hour");
    queue.update(100, true);
    const discovery = passLandmarks(journey, drive, [place], 1990, 2010, true);
    if (discovery) queue.enqueue(journey.places[discovery.id], true);
    expect(journey.places[place.id]).toBe("Lake · Lac de Avel");
    expect(passLandmarks(journey, drive, [place], 2010, 1990, true, true)).toBeNull();
    expect(passLandmarks(journey, drive, [place], 1990, 2010, true)).toBeNull();
    queue.enqueue("Summit · Col de Brume", true);
    queue.enqueue("Glacier");
    queue.update(900, true);
    expect(present.mock.calls).toEqual([["Sage"], [null]]);
    queue.update(5000, false);
    queue.update(8660, false);
    queue.update(9680, false);
    queue.update(13340, false);
    queue.update(20000, false);
    expect(present.mock.calls).toEqual([
      ["Sage"], [null], ["Lake · Lac de Avel"], [null], ["Summit · Col de Brume"], [null],
    ]);
    expect(drive.placeIds).toEqual([place.id]);
  });
});

it("renders journey collection, locked rewards, drive details and sharing", () => {
  const j = migrateJourney({ cars: { car: 50 }, places: { "42:4": "Summit · Col de Avel · 300 m" } });
  const d = newDrive("Coupe"); d.metres = 6000; d.seconds = 300; d.topKmh = 90; d.bestFlow = 65;
  const html = renderToStaticMarkup(createElement(JourneyPanel, { journey: j, drive: d, carId: "car", current: { time: "12:30", weather: "Clear", trip: "6.0 km", pace: "80 km/h" }, onAccent: () => undefined }));
  expect(html).toContain("Collected places");
  expect(html).toContain("Sage");
  expect(html).toContain("300s flow");
  expect(html).toContain("50 km");
  const summary = renderToStaticMarkup(createElement(DriveSummary, { drive: d, onLeave: () => undefined }));
  for (const label of ["6.0", "0h 5m", "72", "90", "65", "Share", "Continue leaving"]) expect(summary).toContain(label);
});
