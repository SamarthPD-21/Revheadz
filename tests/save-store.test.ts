import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearSlot,
  finiteNumber,
  isRecord,
  oneOf,
  readSlot,
  saveFailure,
  slotKey,
  stringList,
  subscribeSaveFailure,
  writeSlot,
  type SaveFailure,
  type SaveStorage,
  type Slot,
} from "../lib/save/store";

interface Prefs {
  volume: number;
  units: "kmh" | "mph";
}

const OLD_KEY = "revheadz:old-prefs";
const KEY = "revheadz:save:prefs";
const COPY = `${KEY}:corrupt`;

const parsePrefs = (data: unknown): Prefs | null => {
  if (!isRecord(data)) return null;
  const volume = finiteNumber(data.volume, 0, 1);
  const units = oneOf(data.units, ["kmh", "mph"] as const);
  return volume === null || units === null ? null : { volume, units };
};

const plain: Slot<Prefs> = {
  name: "prefs",
  version: 2,
  // version 1 kept the volume as a percentage and had no units
  parse: (data, version) =>
    version === 1 && isRecord(data) ? parsePrefs({ volume: Number(data.percent) / 100, units: "kmh" }) : parsePrefs(data),
  fallback: () => ({ volume: 0.5, units: "kmh" }),
};

const withOld: Slot<Prefs> = {
  ...plain,
  legacy: (read) => {
    const raw = read(OLD_KEY);
    return raw === null ? null : (JSON.parse(raw) as Prefs);
  },
};

const FALLBACK: Prefs = { volume: 0.5, units: "kmh" };
const LOUD: Prefs = { volume: 0.9, units: "mph" };

function memory(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  const storage: SaveStorage = {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
  return { items, storage };
}

const throwing = (error: unknown) => () => {
  throw error;
};
const quota = () => new DOMException("no room", "QuotaExceededError");
const denied = () => new DOMException("denied", "SecurityError");

/** Leaves no failure behind for the next test. */
const settle = () => void writeSlot(plain, LOUD, memory().storage);

beforeEach(settle);
afterEach(() => {
  vi.unstubAllGlobals();
  settle();
});

describe("reading and writing", () => {
  it("round trips a value under the versioned key", () => {
    const { items, storage } = memory();
    expect(slotKey(plain)).toBe(KEY);
    expect(writeSlot(plain, LOUD, storage)).toEqual({ ok: true });
    expect(items.get(KEY)).toBe('{"v":2,"data":{"volume":0.9,"units":"mph"}}');
    expect(readSlot(plain, storage)).toEqual({ value: LOUD, status: "ok" });
  });

  it("uses localStorage when no storage is given", () => {
    const { items, storage } = memory();
    vi.stubGlobal("localStorage", storage);
    expect(writeSlot(plain, LOUD)).toEqual({ ok: true });
    expect(items.has(KEY)).toBe(true);
    expect(readSlot(plain).value).toEqual(LOUD);
    expect(clearSlot(plain)).toEqual({ ok: true });
    expect(items.size).toBe(0);
  });

  it("returns the fallback as missing when nothing is stored", () => {
    expect(readSlot(plain, memory().storage)).toEqual({ value: FALLBACK, status: "missing" });
    expect(readSlot(withOld, memory().storage)).toEqual({ value: FALLBACK, status: "missing" });
  });

  it("migrates version 1 data and stores it as version 2 on the next write", () => {
    const { items, storage } = memory({ [KEY]: '{"v":1,"data":{"percent":80}}' });
    const read = readSlot(plain, storage);
    expect(read).toEqual({ value: { volume: 0.8, units: "kmh" }, status: "ok" });
    expect(writeSlot(plain, read.value, storage)).toEqual({ ok: true });
    expect(JSON.parse(items.get(KEY)!)).toEqual({ v: 2, data: { volume: 0.8, units: "kmh" } });
    expect(items.has(COPY)).toBe(false);
  });
});

describe("old keys", () => {
  const old = JSON.stringify(LOUD);

  it("reads the old key and leaves it untouched through write and clear", () => {
    const { items, storage } = memory({ [OLD_KEY]: old });
    expect(readSlot(withOld, storage)).toEqual({ value: LOUD, status: "legacy" });
    expect([...items.keys()]).toEqual([OLD_KEY]);
    writeSlot(withOld, FALLBACK, storage);
    expect(readSlot(withOld, storage)).toEqual({ value: FALLBACK, status: "ok" });
    clearSlot(withOld, storage);
    expect(items.get(OLD_KEY)).toBe(old);
  });

  it("does not bring old data back after clearing", () => {
    const { items, storage } = memory({ [OLD_KEY]: old });
    expect(clearSlot(withOld, storage)).toEqual({ ok: true });
    expect(items.has(KEY)).toBe(true);
    expect(readSlot(withOld, storage)).toEqual({ value: FALLBACK, status: "missing" });
    expect(writeSlot(withOld, LOUD, storage)).toEqual({ ok: true });
    expect(readSlot(withOld, storage)).toEqual({ value: LOUD, status: "ok" });
    expect(items.has(COPY)).toBe(false);
  });

  it("rejects old data the slot does not accept", () => {
    for (const bad of ['{"volume":7,"units":"mph"}', "not json"]) {
      expect(readSlot(withOld, memory({ [OLD_KEY]: bad }).storage)).toEqual({ value: FALLBACK, status: "corrupt" });
    }
  });

  it("reports blocked when only the old key cannot be read", () => {
    const { storage } = memory();
    const getItem = (key: string) => (key === OLD_KEY ? throwing(denied())() : storage.getItem(key));
    expect(readSlot(withOld, { ...storage, getItem })).toEqual({ value: FALLBACK, status: "blocked" });
  });
});

describe("corrupt data", () => {
  const corrupt = [
    "{oops",
    "",
    "null",
    "[]",
    '{"data":{}}',
    '{"v":"2","data":{}}',
    '{"v":2}',
    '{"v":2,"data":{"volume":"loud"}}',
  ];

  it.each(corrupt)("falls back, and keeps a copy before overwriting: %s", (text) => {
    const { items, storage } = memory({ [KEY]: text, [OLD_KEY]: JSON.stringify(LOUD) });
    expect(readSlot(withOld, storage)).toEqual({ value: FALLBACK, status: "corrupt" });
    expect(items.has(COPY)).toBe(false);
    expect(writeSlot(withOld, LOUD, storage)).toEqual({ ok: true });
    expect(items.get(COPY)).toBe(text);
    expect(readSlot(withOld, storage)).toEqual({ value: LOUD, status: "ok" });
  });

  it("makes the copy only once", () => {
    const { items, storage } = memory({ [KEY]: "first" });
    writeSlot(plain, LOUD, storage);
    writeSlot(plain, FALLBACK, storage);
    expect(items.get(COPY)).toBe("first");
    items.set(KEY, "second");
    expect(writeSlot(plain, LOUD, storage)).toEqual({ ok: true });
    expect(items.get(COPY)).toBe("first");
  });

  it("keeps a copy before clearing", () => {
    const { items, storage } = memory({ [KEY]: "{oops" });
    expect(clearSlot(plain, storage)).toEqual({ ok: true });
    expect([...items]).toEqual([[COPY, "{oops"]]);
  });

  it("does not overwrite the original when the copy cannot be kept", () => {
    const { items, storage } = memory({ [KEY]: "{oops" });
    const setItem = (key: string, value: string) => (key === COPY ? throwing(quota())() : storage.setItem(key, value));
    expect(writeSlot(plain, LOUD, { ...storage, setItem })).toEqual({ ok: false, reason: "full" });
    expect(items.get(KEY)).toBe("{oops");
  });

  it("treats a parser that throws as corrupt data", () => {
    const slot: Slot<Prefs> = { ...plain, parse: throwing(new Error("bad parser")) };
    const { storage } = memory({ [KEY]: '{"v":2,"data":{}}' });
    expect(readSlot(slot, storage)).toEqual({ value: FALLBACK, status: "corrupt" });
    expect(writeSlot(slot, LOUD, storage)).toEqual({ ok: true });
  });
});

describe("newer data", () => {
  it.each(['{"v":3,"data":{"sound":{}}}', '{"v":3,"other":1}'])("is never written over or cleared: %s", (text) => {
    const { items, storage } = memory({ [KEY]: text, [OLD_KEY]: JSON.stringify(LOUD) });
    expect(readSlot(withOld, storage)).toEqual({ value: FALLBACK, status: "newer" });
    expect(writeSlot(withOld, LOUD, storage)).toEqual({ ok: false, reason: "newer" });
    expect(clearSlot(withOld, storage)).toEqual({ ok: false, reason: "newer" });
    expect(saveFailure()).toEqual({ slot: "prefs", reason: "newer" });
    expect(items.get(KEY)).toBe(text);
    expect(items.has(COPY)).toBe(false);
  });
});

describe("failures", () => {
  it.each([
    ["full", quota()],
    ["full", Object.assign(new Error("old Firefox"), { name: "NS_ERROR_DOM_QUOTA_REACHED" })],
    ["blocked", denied()],
    ["blocked", null],
  ] as const)("reports a %s write and clears it after a good one", (reason, error) => {
    const { storage } = memory();
    const bad: SaveStorage = { ...storage, setItem: throwing(error) };
    const heard: (SaveFailure | null)[] = [];
    const stop = subscribeSaveFailure((failure) => heard.push(failure));
    expect(saveFailure()).toBeNull();
    expect(writeSlot(plain, LOUD, bad)).toEqual({ ok: false, reason });
    expect(saveFailure()).toEqual({ slot: "prefs", reason });
    expect(writeSlot(plain, LOUD, storage)).toEqual({ ok: true });
    expect(writeSlot(plain, LOUD, storage)).toEqual({ ok: true });
    expect(saveFailure()).toBeNull();
    expect(heard).toEqual([{ slot: "prefs", reason }, null]);
    stop();
    writeSlot(plain, LOUD, bad);
    expect(heard).toHaveLength(2);
  });

  it("reports a clear that fails", () => {
    const { storage } = memory();
    expect(clearSlot(plain, { ...storage, removeItem: throwing(denied()) })).toEqual({ ok: false, reason: "blocked" });
    expect(clearSlot(withOld, { ...storage, setItem: throwing(quota()) })).toEqual({ ok: false, reason: "full" });
    expect(saveFailure()).toEqual({ slot: "prefs", reason: "full" });
  });

  it("survives a listener that throws and still tells the others", () => {
    const heard = vi.fn();
    const stops = [subscribeSaveFailure(throwing(new Error("bad listener"))), subscribeSaveFailure(heard)];
    const { storage } = memory();
    expect(writeSlot(plain, LOUD, { ...storage, setItem: throwing(quota()) })).toEqual({ ok: false, reason: "full" });
    expect(heard).toHaveBeenCalledTimes(1);
    stops.forEach((stop) => stop());
  });

  it("refuses values that cannot be stored and keeps what was there", () => {
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    const slot: Slot<unknown> = { name: "any", version: 1, parse: (data) => data, fallback: () => null };
    const { items, storage } = memory({ "revheadz:save:any": '{"v":1,"data":1}' });
    for (const value of [loop, undefined]) {
      expect(writeSlot(slot, value, storage)).toEqual({ ok: false, reason: "blocked" });
    }
    expect(items.get("revheadz:save:any")).toBe('{"v":1,"data":1}');
  });
});

describe("no usable storage", () => {
  const expectBlocked = () => {
    expect(readSlot(withOld)).toEqual({ value: FALLBACK, status: "blocked" });
    expect(writeSlot(withOld, LOUD)).toEqual({ ok: false, reason: "blocked" });
    expect(clearSlot(withOld)).toEqual({ ok: false, reason: "blocked" });
    expect(saveFailure()).toEqual({ slot: "prefs", reason: "blocked" });
  };

  it("copes with localStorage not existing", () => {
    vi.stubGlobal("localStorage", undefined);
    expectBlocked();
  });

  it("copes with a localStorage getter that throws", () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, get: throwing(denied()) });
    try {
      expectBlocked();
    } finally {
      if (original) Object.defineProperty(globalThis, "localStorage", original);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  });

  it("copes with storage whose every method throws", () => {
    const fail = throwing(denied());
    vi.stubGlobal("localStorage", { getItem: fail, setItem: fail, removeItem: fail });
    expectBlocked();
  });
});

describe("parsing helpers", () => {
  it("isRecord accepts plain objects only", () => {
    expect(isRecord({})).toBe(true);
    for (const value of [null, undefined, [], "a", 1]) expect(isRecord(value)).toBe(false);
  });

  it("finiteNumber rejects other types and values out of range", () => {
    expect(finiteNumber(-3)).toBe(-3);
    expect(finiteNumber(0, 0, 1)).toBe(0);
    expect(finiteNumber(1, 0, 1)).toBe(1);
    for (const value of [-0.1, 1.1, NaN, Infinity, "0.5", null, undefined]) expect(finiteNumber(value, 0, 1)).toBeNull();
  });

  it("oneOf returns only listed values", () => {
    expect(oneOf("b", ["a", "b"])).toBe("b");
    for (const value of ["c", 1, null, undefined]) expect(oneOf(value, ["a", "b"])).toBeNull();
  });

  it("stringList drops other types and caps the length", () => {
    expect(stringList(["a", 1, "b", null, "c"], 2)).toEqual(["a", "b"]);
    expect(stringList([], 2)).toEqual([]);
    expect(stringList("abc", 2)).toBeNull();
  });
});
