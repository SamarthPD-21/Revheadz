import { oneOf, type Slot } from "./store";

export type GarageLayout = "compact" | "detailed";
export const DEFAULT_GARAGE_LAYOUT: GarageLayout = "compact";
export const GARAGE_LAYOUT_KEY = "revheadz:garage-layout";

function uniqueStrings(value: unknown, max: number): string[] | null {
  if (!Array.isArray(value)) return null;
  const list: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string" || seen.has(item)) continue;
    seen.add(item);
    list.push(item);
    if (list.length >= max) break;
  }
  return list;
}

export const favouritesSlot: Slot<string[]> = {
  name: "favourites",
  version: 1,
  parse: (data) => uniqueStrings(data, Infinity),
  fallback: () => [],
  legacy: (read) => {
    const raw = read("revheadz:favourites");
    return raw === null ? null : uniqueStrings(JSON.parse(raw), Infinity);
  },
};

export const recentSlot: Slot<string[]> = {
  name: "recent",
  version: 1,
  parse: (data) => uniqueStrings(data, 6),
  fallback: () => [],
  legacy: (read) => {
    const raw = read("revheadz:recent");
    return raw === null ? null : uniqueStrings(JSON.parse(raw), 6);
  },
};

function oldLayout(raw: unknown): GarageLayout | null {
  if (typeof raw !== "string") return null;
  const text = raw.trim();
  if (text === "compact" || text === "detailed") return text;
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed === "compact" || parsed === "detailed" ? parsed : null;
  } catch {
    return null;
  }
}

export function parseGarageLayout(raw: string | null | undefined): GarageLayout {
  return oldLayout(raw) ?? DEFAULT_GARAGE_LAYOUT;
}

export const garageLayoutSlot: Slot<GarageLayout> = {
  name: "garage-layout",
  version: 1,
  parse: (data) => oneOf(data, ["compact", "detailed"] as const),
  fallback: () => DEFAULT_GARAGE_LAYOUT,
  legacy: (read) => oldLayout(read(GARAGE_LAYOUT_KEY)),
};
