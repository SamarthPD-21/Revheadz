import { DISTANCE_SPLITS, SPEED_SPLITS, type SplitResult } from "../track/runTimer";
import type { TimeOfDay } from "../ui/trackTime";
import { finiteNumber, isRecord, oneOf, readSlot, writeSlot, type SaveStorage, type Slot } from "./store";

/** A car's best split times by split id, and its top speed. */
export interface TrackBests {
  [split: string]: SplitResult | undefined;
  top?: { ms: 0; kmh: number };
}

const SPLIT_IDS = [...SPEED_SPLITS, ...DISTANCE_SPLITS].map((s) => s.id);
/** An hour: the longest split at walking pace takes far less. */
const MAX_MS = 3_600_000;
const MAX_KMH = 1000;

function parseSplit(data: unknown): SplitResult | null {
  if (!isRecord(data)) return null;
  const ms = finiteNumber(data.ms, 1, MAX_MS);
  if (ms === null) return null;
  // speed splits have no speed at the line
  if (data.kmh === undefined) return { ms };
  const kmh = finiteNumber(data.kmh, 0, MAX_KMH);
  return kmh === null ? null : { ms, kmh };
}

/** The usable bests in stored data, each judged on its own; null when it is not a set of bests. */
export function parseTrackBests(data: unknown): TrackBests | null {
  if (!isRecord(data)) return null;
  const bests: TrackBests = {};
  for (const id of SPLIT_IDS) {
    const split = parseSplit(data[id]);
    if (split) bests[id] = split;
  }
  if (isRecord(data.top) && data.top.ms === 0) {
    const kmh = finiteNumber(data.top.kmh, 0, MAX_KMH);
    if (kmh) bests.top = { ms: 0, kmh };
  }
  return bests;
}

export function trackBestSlot(vehicleId: string): Slot<TrackBests> {
  return {
    name: `track-best:${vehicleId}`,
    version: 1,
    parse: parseTrackBests,
    fallback: () => ({}),
    legacy: (read) => JSON.parse(read(`revheadz:pb:${vehicleId}`) ?? "null") as TrackBests | null,
  };
}

/** Whether the shift log is shown. */
export const shiftLogSlot: Slot<boolean> = {
  name: "shift-log",
  version: 1,
  parse: (data) => oneOf(data, [true, false]),
  fallback: () => true,
  legacy: (read) => {
    const raw = read("revheadz:shiftlog");
    return raw === null ? null : raw !== "0";
  },
};

export const trackTimeSlot: Slot<TimeOfDay> = {
  name: "track-time",
  version: 1,
  parse: (data) => oneOf(data, ["night", "dusk"]),
  fallback: () => "night",
  legacy: (read) => read("revheadz:track-time") as TimeOfDay | null,
};

/** The better of each best; the first argument itself when the second improves nothing. */
function better(a: TrackBests, b: TrackBests): TrackBests {
  const next: TrackBests = { ...a };
  let changed = false;
  for (const id of SPLIT_IDS) {
    const old = a[id];
    const split = b[id];
    if (split && (!old || split.ms < old.ms)) {
      next[id] = split;
      changed = true;
    }
  }
  if (b.top && b.top.kmh > (a.top?.kmh ?? 0)) {
    next.top = b.top;
    changed = true;
  }
  return changed ? next : a;
}

/**
 * Adds a run to a car's bests and saves them if any improved. What is stored is read again first,
 * so a faster time set in another tab is kept. Returns `current` itself when nothing improved.
 */
export function recordTrackBests(vehicleId: string, current: TrackBests, run: Record<string, SplitResult | undefined>, storage?: SaveStorage): TrackBests {
  const improved = better(current, parseTrackBests(run) ?? {});
  if (improved === current) return current;
  const slot = trackBestSlot(vehicleId);
  const next = better(readSlot(slot, storage).value, improved);
  writeSlot(slot, next, storage);
  return next;
}
