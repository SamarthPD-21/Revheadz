import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const RECENT_OLD_KEY = "revheadz:recent";
const RECENT_KEY = "revheadz:save:recent";
const FAVOURITES_OLD_KEY = "revheadz:favourites";
const FAVOURITES_KEY = "revheadz:save:favourites";

type Store = typeof import("../lib/garageStore");

async function loadStore(): Promise<Store> {
  vi.resetModules();
  return import("../lib/garageStore");
}

function storedData(storage: Pick<Storage, "getItem">, key: string): unknown {
  const raw = storage.getItem(key);
  return raw === null ? null : (JSON.parse(raw) as { v: number; data: unknown }).data;
}

function memoryStorage(seed?: Record<string, string>) {
  const data = new Map<string, string>(Object.entries(seed ?? {}));
  return {
    data,
    getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    clear: () => {
      data.clear();
    },
    key: (index: number) => Array.from(data.keys())[index] ?? null,
    get length() {
      return data.size;
    },
  };
}

beforeEach(() => {
  vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  vi.stubGlobal("localStorage", memoryStorage());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("garage recents", () => {
  it("records a successful cruise start only when ignition is running outside benchmark", async () => {
    const { canRecordCruiseRun } = await loadStore();
    expect(canRecordCruiseRun("off", false)).toBe(false);
    expect(canRecordCruiseRun("cranking", false)).toBe(false);
    expect(canRecordCruiseRun("running", false)).toBe(true);
    expect(canRecordCruiseRun("running", true)).toBe(false);
  });

  it("leaves recents untouched when a run never reaches running", async () => {
    const { canRecordCruiseRun, markDriven } = await loadStore();
    const before = localStorage.getItem(RECENT_KEY);

    if (canRecordCruiseRun("off", false)) markDriven("miata");
    if (canRecordCruiseRun("cranking", false)) markDriven("miata");

    expect(localStorage.getItem(RECENT_KEY)).toBe(before);
  });

  it("stores recents newest first under the new key", async () => {
    const { markDriven } = await loadStore();
    markDriven("car-a");
    markDriven("car-b");
    markDriven("car-c");

    expect(localStorage.getItem(RECENT_KEY)).toBe('{"v":1,"data":["car-c","car-b","car-a"]}');
  });

  it("deduplicates by moving an existing vehicle to the front", async () => {
    const { markDriven } = await loadStore();
    markDriven("car-a");
    markDriven("car-b");
    markDriven("car-c");
    markDriven("car-b");

    expect(storedData(localStorage, RECENT_KEY)).toEqual(["car-b", "car-c", "car-a"]);
  });

  it("keeps only the six most recent vehicles", async () => {
    const { markDriven } = await loadStore();
    for (const id of ["a", "b", "c", "d", "e", "f", "g"]) markDriven(id);

    expect(storedData(localStorage, RECENT_KEY)).toEqual(["g", "f", "e", "d", "c", "b"]);
  });

  it("loads recents from the old key and leaves the old key as it was", async () => {
    const old = JSON.stringify(["car-a", "car-b"]);
    const storage = memoryStorage({ [RECENT_OLD_KEY]: old });
    vi.stubGlobal("localStorage", storage);
    const { markDriven } = await loadStore();

    markDriven("car-c");

    expect(storedData(storage, RECENT_KEY)).toEqual(["car-c", "car-a", "car-b"]);
    expect(storage.getItem(RECENT_OLD_KEY)).toBe(old);
  });

  it("keeps old recents free of duplicates and capped at six", async () => {
    const old = JSON.stringify(["a", "b", "a", 7, "c", "d", "e", "f", "g"]);
    const storage = memoryStorage({ [RECENT_OLD_KEY]: old });
    vi.stubGlobal("localStorage", storage);
    const { markDriven } = await loadStore();

    markDriven("h");

    expect(storedData(storage, RECENT_KEY)).toEqual(["h", "a", "b", "c", "d", "e"]);
    expect(storage.getItem(RECENT_OLD_KEY)).toBe(old);
  });

  it("tolerates blocked storage without throwing", async () => {
    const blocked = memoryStorage();
    blocked.getItem = () => {
      throw new Error("blocked");
    };
    blocked.setItem = () => {
      throw new Error("blocked");
    };
    vi.stubGlobal("localStorage", blocked);

    const { markDriven } = await loadStore();
    expect(() => markDriven("car-a")).not.toThrow();
    expect(() => markDriven("car-a")).not.toThrow();
  });

  it("keeps recent changes in memory when storage rejects writes", async () => {
    const attempts: string[] = [];
    const blocked = memoryStorage();
    blocked.setItem = (_key, value) => {
      attempts.push(value);
      throw new Error("blocked");
    };
    vi.stubGlobal("localStorage", blocked);
    const { markDriven } = await loadStore();

    markDriven("car-a");
    markDriven("car-b");

    expect(attempts.at(-1)).toBe('{"v":1,"data":["car-b","car-a"]}');
  });
});

describe("garage favourites", () => {
  it("stores favourites under the new key", async () => {
    const { toggleFavourite } = await loadStore();
    expect(toggleFavourite("car-a")).toBe(true);
    expect(toggleFavourite("car-b")).toBe(true);
    expect(toggleFavourite("car-a")).toBe(false);

    expect(localStorage.getItem(FAVOURITES_KEY)).toBe('{"v":1,"data":["car-b"]}');
  });

  it("loads favourites from the old key and leaves the old key as it was", async () => {
    const old = JSON.stringify(["car-a", "car-b", "car-a"]);
    const storage = memoryStorage({ [FAVOURITES_OLD_KEY]: old });
    vi.stubGlobal("localStorage", storage);
    const { toggleFavourite } = await loadStore();

    expect(toggleFavourite("car-c")).toBe(true);

    expect(storedData(storage, FAVOURITES_KEY)).toEqual(["car-a", "car-b", "car-c"]);
    expect(storage.getItem(FAVOURITES_OLD_KEY)).toBe(old);
  });

  it("keeps favourite changes in memory when storage is blocked", async () => {
    const blocked = memoryStorage();
    blocked.getItem = () => {
      throw new Error("blocked");
    };
    blocked.setItem = () => {
      throw new Error("blocked");
    };
    vi.stubGlobal("localStorage", blocked);
    const { toggleFavourite } = await loadStore();

    expect(toggleFavourite("car-a")).toBe(true);
    expect(toggleFavourite("car-b")).toBe(true);
    expect(toggleFavourite("car-a")).toBe(false);
  });
});
