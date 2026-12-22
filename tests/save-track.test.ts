import { afterEach, describe, expect, it, vi } from "vitest";
import { parseQuarterMileBest, readQuarterMileBest } from "../components/GarageGrid";
import { readSlot, writeSlot, type SaveStorage } from "../lib/save/store";
import { parseTrackBests, recordTrackBests, shiftLogSlot, trackBestSlot, trackTimeSlot } from "../lib/save/track";
import { loadTrackTime, saveTrackTime } from "../lib/ui/trackTime";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

const CAR = "supra_mk4";
const OLD_KEY = `revheadz:pb:${CAR}`;
const KEY = `revheadz:save:track-best:${CAR}`;
const BESTS = { "0-100": { ms: 4321.5 }, "1/4": { ms: 12345.6, kmh: 189.2 }, top: { ms: 0 as const, kmh: 251.4 } };
const OLD = JSON.stringify(BESTS);

function memory(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  const storage: SaveStorage = {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
  return { items, storage };
}

function blocked(): SaveStorage {
  const fail = () => {
    throw new Error("Storage blocked");
  };
  return { getItem: fail, setItem: fail, removeItem: fail };
}

const stored = (storage: SaveStorage) => readSlot(trackBestSlot(CAR), storage).value;

afterEach(() => void vi.unstubAllGlobals());

describe("track bests", () => {
  it("loads old bests for the track page and the garage card", () => {
    const { items, storage } = memory({ [OLD_KEY]: OLD });
    vi.stubGlobal("localStorage", storage);
    expect(readSlot(trackBestSlot(CAR))).toEqual({ value: BESTS, status: "legacy" });
    expect(readQuarterMileBest(CAR)).toBe(12345.6);
    expect(readQuarterMileBest("skyline_r34")).toBeNull();
    expect([...items]).toEqual([[OLD_KEY, OLD]]);
  });

  it("keeps the other old bests when one improves, and leaves the old key as it was", () => {
    const { items, storage } = memory({ [OLD_KEY]: OLD });
    vi.stubGlobal("localStorage", storage);
    const next = recordTrackBests(CAR, stored(storage), { "1/4": { ms: 11999, kmh: 195 } });
    expect(next).toEqual({ ...BESTS, "1/4": { ms: 11999, kmh: 195 } });
    expect(stored(storage)).toEqual(next);
    expect(readQuarterMileBest(CAR)).toBe(11999);
    expect(items.get(OLD_KEY)).toBe(OLD);
  });

  it.each([
    null,
    12345,
    {},
    { ms: "12345", kmh: 189 },
    { ms: null, kmh: 189 },
    { ms: 0, kmh: 189 },
    { ms: -5, kmh: 189 },
    { ms: 1e12, kmh: 189 },
    { ms: Infinity, kmh: 189 },
    { ms: 12345, kmh: null },
    { ms: 12345, kmh: "189" },
    { ms: 12345, kmh: -1 },
    { ms: 12345, kmh: 1e6 },
    { ms: 12345, kmh: NaN },
  ])("drops a broken split without losing the others: %j", (split) => {
    expect(parseTrackBests({ ...BESTS, "1/4": split })).toEqual({ "0-100": BESTS["0-100"], top: BESTS.top });
  });

  it.each([null, { ms: 0 }, { ms: 0, kmh: null }, { ms: 0, kmh: 0 }, { ms: 0, kmh: 1e6 }, { ms: 5, kmh: 200 }])("drops a broken top speed alone: %j", (top) => {
    expect(parseTrackBests({ ...BESTS, top })).toEqual({ "0-100": BESTS["0-100"], "1/4": BESTS["1/4"] });
  });

  it("starts empty when the old record cannot be read at all", () => {
    for (const raw of ["{oops", "[]", "null", "7"]) expect(stored(memory({ [OLD_KEY]: raw }).storage)).toEqual({});
  });

  it("never replaces a faster time or a higher top speed", () => {
    const { items, storage } = memory({ [OLD_KEY]: OLD });
    const current = stored(storage);
    expect(recordTrackBests(CAR, current, { "1/4": { ms: 12400, kmh: 200 }, "0-100": { ms: 4321.5 } }, storage)).toBe(current);
    expect(recordTrackBests(CAR, current, { top: { ms: 0, kmh: 250 } }, storage)).toBe(current);
    expect(items.has(KEY)).toBe(false);
  });

  it("keeps a faster time saved by another tab", () => {
    const { storage } = memory();
    recordTrackBests(CAR, {}, { "1/4": { ms: 11000, kmh: 210 } }, storage);
    const next = recordTrackBests(CAR, {}, { "1/4": { ms: 12000, kmh: 190 }, "1/8": { ms: 7000, kmh: 150 } }, storage);
    expect(next).toEqual({ "1/4": { ms: 11000, kmh: 210 }, "1/8": { ms: 7000, kmh: 150 } });
    expect(stored(storage)).toEqual(next);
  });

  it("gives null for blocked storage and still keeps bests for the visit", () => {
    vi.stubGlobal("localStorage", blocked());
    expect(readQuarterMileBest(CAR)).toBeNull();
    const first = recordTrackBests(CAR, {}, { "1/4": { ms: 12000, kmh: 190 } });
    expect(recordTrackBests(CAR, first, { "0-100": { ms: 4000 } })).toEqual({ "1/4": { ms: 12000, kmh: 190 }, "0-100": { ms: 4000 } });
  });

  it("uses the same rules for a raw old record", () => {
    expect(parseQuarterMileBest(OLD)).toBe(12345.6);
    expect(parseQuarterMileBest('{"1/4":{"ms":12345,"kmh":null}}')).toBeNull();
  });
});

describe("shift log switch", () => {
  it.each([["0", false], ["1", true]] as const)("reads the old value %s", (raw, on) => {
    const { items, storage } = memory({ "revheadz:shiftlog": raw });
    expect(readSlot(shiftLogSlot, storage)).toEqual({ value: on, status: "legacy" });
    writeSlot(shiftLogSlot, !on, storage);
    expect(readSlot(shiftLogSlot, storage)).toEqual({ value: !on, status: "ok" });
    expect(items.get("revheadz:shiftlog")).toBe(raw);
  });

  it("is on by default", () => {
    expect(readSlot(shiftLogSlot, memory().storage).value).toBe(true);
    expect(readSlot(shiftLogSlot, blocked()).value).toBe(true);
  });
});

describe("track time of day", () => {
  it("reads the old value, saves a new one and leaves the old key", () => {
    const { items, storage } = memory({ "revheadz:track-time": "dusk" });
    vi.stubGlobal("localStorage", storage);
    expect(loadTrackTime()).toBe("dusk");
    saveTrackTime("night");
    expect(loadTrackTime()).toBe("night");
    expect(items.get("revheadz:track-time")).toBe("dusk");
  });

  it("is night when nothing usable is stored", () => {
    for (const storage of [memory().storage, memory({ "revheadz:track-time": "noon" }).storage, blocked()]) {
      expect(readSlot(trackTimeSlot, storage).value).toBe("night");
    }
  });
});
