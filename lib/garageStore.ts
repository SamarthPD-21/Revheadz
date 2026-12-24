"use client";

import { useSyncExternalStore } from "react";
import { favouritesSlot, recentSlot } from "./save/garage";
import { readSlot, slotKey, writeSlot } from "./save/store";

/**
 * Per-browser garage conveniences: favourite vehicles and recently driven ones.
 * Stored through the save store; every access is guarded so private windows and
 * blocked storage simply behave as an empty garage.
 */
const SLOTS = { favourites: favouritesSlot, recent: recentSlot } as const;
type Key = keyof typeof SLOTS;
const KEYS = { favourites: slotKey(favouritesSlot), recent: slotKey(recentSlot) } as const;

const EMPTY: readonly string[] = [];
const cache: Partial<Record<Key, readonly string[]>> = {};
const listeners = new Set<() => void>();

function read(key: Key): readonly string[] {
  if (cache[key]) return cache[key]!;
  const list = readSlot(SLOTS[key]).value;
  const stable = list.length === 0 ? EMPTY : list;
  cache[key] = stable;
  return stable;
}

function write(key: Key, list: readonly string[]) {
  cache[key] = list.length === 0 ? EMPTY : list;
  writeSlot(SLOTS[key], [...list]);
  listeners.forEach((l) => l());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEYS.favourites || e.key === KEYS.recent || e.key === null) {
      delete cache.favourites;
      delete cache.recent;
      fn();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(fn);
    window.removeEventListener("storage", onStorage);
  };
}

export function useStoredList(key: Key): readonly string[] {
  return useSyncExternalStore(
    subscribe,
    () => read(key),
    () => EMPTY,
  );
}

export function toggleFavourite(id: string): boolean {
  const list = read("favourites");
  const on = !list.includes(id);
  write("favourites", on ? [...list, id] : list.filter((x) => x !== id));
  return on;
}

/** Most recent first, at most six. */
export function markDriven(id: string) {
  write("recent", [id, ...read("recent").filter((x) => x !== id)].slice(0, 6));
}

export function canRecordCruiseRun(ignition: string, isBenchmark: boolean): boolean {
  return ignition === "running" && !isBenchmark;
}
