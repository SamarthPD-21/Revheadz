/**
 * One place for everything kept between visits. Each slot has a name, a version and a parser, so
 * saved data is checked before it is used, and a write that fails is reported instead of lost.
 * Nothing here throws, whatever the browser does with storage.
 */

export interface SaveStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface Slot<T> {
  name: string;
  version: number;
  /** Checks stored data, bringing older versions up to date; null when it cannot be used. */
  parse(data: unknown, version: number): T | null;
  /** The value when nothing usable is stored. Must not throw. */
  fallback(): T;
  /** Reads data from before this store; the result still goes through `parse`. */
  legacy?(read: (key: string) => string | null): T | null;
}

export type ReadStatus = "ok" | "legacy" | "missing" | "corrupt" | "newer" | "blocked";
export type FailureReason = "blocked" | "full" | "newer";
export type SaveResult = { ok: true } | { ok: false; reason: FailureReason };
export interface SaveFailure {
  /** Name of the slot that could not be saved. */
  slot: string;
  reason: FailureReason;
}

type Stored<T> = { status: "ok"; value: T } | { status: "missing" | "cleared" | "newer" } | { status: "corrupt"; text: string };

export function slotKey(slot: { name: string }): string {
  return `revheadz:save:${slot.name}`;
}

/** The given storage or the browser's; throws when there is none, so callers guard it. */
function open(storage?: SaveStorage): SaveStorage {
  const found = storage ?? globalThis.localStorage;
  if (!found) throw new Error("no storage");
  return found;
}

function parseWith<T>(slot: Slot<T>, data: unknown, version: number): T | null {
  try {
    return slot.parse(data, version) ?? null;
  } catch {
    return null;
  }
}

/** What the slot's own key holds. Throws only when storage does. */
function inspect<T>(slot: Slot<T>, storage: SaveStorage): Stored<T> {
  const text = storage.getItem(slotKey(slot));
  if (text === null) return { status: "missing" };
  let saved: unknown;
  try {
    saved = JSON.parse(text);
  } catch {
    return { status: "corrupt", text };
  }
  if (!isRecord(saved) || !Number.isInteger(saved.v)) return { status: "corrupt", text };
  const version = saved.v as number;
  // checked first: a newer version may have changed the rest of the layout
  if (version > slot.version) return { status: "newer" };
  if (saved.empty === true) return { status: "cleared" };
  const value = "data" in saved ? parseWith(slot, saved.data, version) : null;
  return value === null ? { status: "corrupt", text } : { status: "ok", value };
}

function readLegacy<T>(slot: Slot<T>, storage: SaveStorage): { value: T | null; status: ReadStatus } {
  if (!slot.legacy) return { value: null, status: "missing" };
  let blocked = false;
  const read = (key: string) => {
    try {
      return storage.getItem(key);
    } catch {
      blocked = true;
      return null;
    }
  };
  try {
    const old = slot.legacy(read) ?? null;
    if (blocked) return { value: null, status: "blocked" };
    if (old === null) return { value: null, status: "missing" };
    const value = parseWith(slot, old, slot.version);
    return { value, status: value === null ? "corrupt" : "legacy" };
  } catch {
    return { value: null, status: blocked ? "blocked" : "corrupt" };
  }
}

export function readSlot<T>(slot: Slot<T>, storage?: SaveStorage): { value: T; status: ReadStatus } {
  try {
    const source = open(storage);
    const stored = inspect(slot, source);
    if (stored.status === "ok") return { value: stored.value, status: "ok" };
    if (stored.status === "missing") {
      const old = readLegacy(slot, source);
      return { value: old.value ?? slot.fallback(), status: old.status };
    }
    return { value: slot.fallback(), status: stored.status === "cleared" ? "missing" : stored.status };
  } catch {
    return { value: slot.fallback(), status: "blocked" };
  }
}

export function writeSlot<T>(slot: Slot<T>, value: T, storage?: SaveStorage): SaveResult {
  return change(slot, storage, (target) => {
    const data = JSON.stringify(value) as string | undefined;
    if (data === undefined) throw new Error("not storable");
    const text = `{"v":${slot.version},"data":${data}}`;
    return () => target.setItem(slotKey(slot), text);
  });
}

/** Forgets the slot. Data under old keys stays where it is but is not read again. */
export function clearSlot<T>(slot: Slot<T>, storage?: SaveStorage): SaveResult {
  return change(slot, storage, (target) => () => {
    if (slot.legacy) target.setItem(slotKey(slot), `{"v":${slot.version},"empty":true}`);
    else target.removeItem(slotKey(slot));
  });
}

/**
 * Runs one change to a slot. `prepare` does whatever can fail before storage is touched. Newer
 * data is left alone, and unreadable data is copied aside first: if the copy cannot be kept, the
 * original is not replaced.
 */
function change<T>(slot: Slot<T>, storage: SaveStorage | undefined, prepare: (target: SaveStorage) => () => void): SaveResult {
  try {
    const target = open(storage);
    const apply = prepare(target);
    const stored = inspect(slot, target);
    if (stored.status === "newer") return failed(slot, "newer");
    if (stored.status === "corrupt") {
      const copy = `${slotKey(slot)}:corrupt`;
      if (target.getItem(copy) === null) target.setItem(copy, stored.text);
    }
    apply();
  } catch (error) {
    return failed(slot, isQuota(error) ? "full" : "blocked");
  }
  if (lastFailure) announce(null);
  return { ok: true };
}

function isQuota(error: unknown): boolean {
  // Firefox used its own name for the same error
  return isRecord(error) && (error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED");
}

type FailureListener = (failure: SaveFailure | null) => void;
let lastFailure: SaveFailure | null = null;
const listeners = new Set<{ call: FailureListener }>();

function announce(failure: SaveFailure | null): void {
  lastFailure = failure;
  for (const listener of [...listeners]) {
    try {
      listener.call(failure);
    } catch {
      // a broken listener must not turn into a failed save
    }
  }
}

function failed(slot: { name: string }, reason: FailureReason): SaveResult {
  announce({ slot: slot.name, reason });
  return { ok: false, reason };
}

/** Calls the listener with each failure, and with null once saving works again. */
export function subscribeSaveFailure(listener: FailureListener): () => void {
  const entry = { call: listener };
  listeners.add(entry);
  return () => {
    listeners.delete(entry);
  };
}

/** The last failure, or null when the latest change was saved. */
export function saveFailure(): SaveFailure | null {
  return lastFailure;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The number, or null when it is not a finite number from min to max. */
export function finiteNumber(value: unknown, min = -Infinity, max = Infinity): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max ? value : null;
}

/** The value when it is in the list, otherwise null. */
export function oneOf<const T>(value: unknown, list: readonly T[]): T | null {
  return list.includes(value as T) ? (value as T) : null;
}

/** The first `max` strings of an array, leaving out anything else; null when it is not an array. */
export function stringList(value: unknown, max: number): string[] | null {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, Math.max(0, max)) : null;
}
