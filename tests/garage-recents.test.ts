import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const RECENT_KEY = "revheadz:recent";

type Store = typeof import("../lib/garageStore");

async function loadStore(): Promise<Store> {
  vi.resetModules();
  return import("../lib/garageStore");
}

function memoryStorage(seed?: Record<string, string>) {
  const data = new Map<string, string>(Object.entries(seed ?? {}));
  return {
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

  it("stores recents newest first", async () => {
    const { markDriven } = await loadStore();
    markDriven("car-a");
    markDriven("car-b");
    markDriven("car-c");

    expect(JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]")).toEqual(["car-c", "car-b", "car-a"]);
  });

  it("deduplicates by moving an existing vehicle to the front", async () => {
    const { markDriven } = await loadStore();
    markDriven("car-a");
    markDriven("car-b");
    markDriven("car-c");
    markDriven("car-b");

    expect(JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]")).toEqual(["car-b", "car-c", "car-a"]);
  });

  it("keeps only the six most recent vehicles", async () => {
    const { markDriven } = await loadStore();
    for (const id of ["a", "b", "c", "d", "e", "f", "g"]) markDriven(id);

    expect(JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]")).toEqual(["g", "f", "e", "d", "c", "b"]);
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
});
