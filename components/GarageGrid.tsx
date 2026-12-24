"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { trackEvent } from "../lib/analytics";
import { playPreview, stopPreview, type PreviewSounds, type PreviewState } from "../lib/audio/preview";
import { toggleFavourite, useStoredList } from "../lib/garageStore";
import type { Spec } from "../lib/cruise/specs";
import {
  DEFAULT_GARAGE_LAYOUT,
  GARAGE_LAYOUT_KEY,
  garageLayoutSlot,
  parseGarageLayout,
  type GarageLayout,
} from "../lib/save/garage";
import { readSlot, slotKey, writeSlot, type SaveStorage } from "../lib/save/store";
import { parseTrackBests, trackBestSlot } from "../lib/save/track";
import type { Silhouette as Kind } from "../lib/vehicles/types";
import { accentVars } from "../lib/ui/accentContrast";
import { VehicleArtImage } from "./CarArt";
import { SaveNotice } from "./SaveNotice";
import { Silhouette } from "./Silhouette";

export interface GarageVehicle {
  id: string;
  name: string;
  type: "car" | "bike";
  description: string;
  character: string;
  cruise: Pick<Spec, "drive" | "kg" | "abs" | "tc" | "esc">;
  engineType: string;
  category: string;
  layout: string;
  displacement: string;
  powerHp: number;
  redlineRpm: number;
  accent: string;
  silhouette: Kind;
  turbo: boolean;
  recorded: boolean;
  make?: string;
  year?: string;
  /** A rendered picture of the car, if it has a 3D model. */
  card: string | null;
  /** Folder the vehicle's sounds are served from. */
  base: string;
  preview: PreviewSounds | null;
}

const FILTERS = [
  { id: "all", label: "All", test: () => true },
  { id: "car", label: "Cars", test: (v: GarageVehicle) => v.type === "car" },
  { id: "bike", label: "Bikes", test: (v: GarageVehicle) => v.type === "bike" },
  { id: "turbo", label: "Forced induction", test: (v: GarageVehicle) => v.turbo },
  { id: "na", label: "Naturally aspirated", test: (v: GarageVehicle) => !v.turbo },
] as const;

export type Filter = (typeof FILTERS)[number]["id"] | "favourites";

const SORTS = {
  featured: { label: "Featured", cmp: () => 0 },
  power: { label: "Most power", cmp: (a: GarageVehicle, b: GarageVehicle) => b.powerHp - a.powerHp },
  redline: { label: "Highest redline", cmp: (a: GarageVehicle, b: GarageVehicle) => b.redlineRpm - a.redlineRpm },
  year: { label: "Newest", cmp: (a: GarageVehicle, b: GarageVehicle) => Number(b.year?.slice(0, 4) ?? 0) - Number(a.year?.slice(0, 4) ?? 0) },
  name: { label: "A to Z", cmp: (a: GarageVehicle, b: GarageVehicle) => a.name.localeCompare(b.name) },
} as const;
export type Sort = keyof typeof SORTS;

export const FILTER_LABELS: readonly { id: Filter; label: string }[] = [...FILTERS.map((f) => ({ id: f.id as Filter, label: f.label })), { id: "favourites", label: "Favourites" }];
export const SORT_OPTIONS: readonly { id: Sort; label: string }[] = (Object.keys(SORTS) as Sort[]).map((id) => ({ id, label: SORTS[id].label }));

const haystack = (v: GarageVehicle) =>
  [v.name, v.make, v.year, v.engineType, v.category, v.layout, v.displacement, v.type === "bike" ? "bike motorcycle" : "car"]
    .join(" ")
    .toLowerCase();

export function applyGarageControls(
  vehicles: readonly GarageVehicle[],
  controls: { filter: Filter; sort: Sort; query: string; favourites: readonly string[] },
): GarageVehicle[] {
  const { filter, sort, query, favourites } = controls;
  const test = filter === "favourites" ? (v: GarageVehicle) => favourites.includes(v.id) : FILTERS.find((x) => x.id === filter)!.test;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return vehicles.filter((v) => {
    if (!test(v)) return false;
    const h = haystack(v);
    return words.every((w) => h.includes(w));
  }).sort(SORTS[sort].cmp);
}

export function resultCountLabel(shown: number, total: number): string {
  const noun = (n: number) => (n === 1 ? "machine" : "machines");
  return shown === total ? `${total} ${noun(total)}` : `${shown} of ${total} ${noun(total)}`;
}

export function vehicleHref(base: string, id: string): string {
  return `${base}/${id}`;
}

export function searchEnterTarget<T>(shown: readonly T[]): T | null {
  return shown.length > 0 ? shown[0] : null;
}

export function surpriseTarget<T>(shown: readonly T[], all: readonly T[]): T | null {
  const pool = shown.length > 0 ? shown : all;
  if (pool.length === 0) return null;
  return pool[Math.floor(Math.random() * pool.length)];
}

/** The quarter-mile time in a record as it was stored before the save store. */
export function parseQuarterMileBest(raw: string | null): number | null {
  try {
    return parseTrackBests(JSON.parse(raw ?? "null"))?.["1/4"]?.ms ?? null;
  } catch {
    return null;
  }
}

export function readQuarterMileBest(id: string): number | null {
  return readSlot(trackBestSlot(id)).value["1/4"]?.ms ?? null;
}

export { DEFAULT_GARAGE_LAYOUT, GARAGE_LAYOUT_KEY, parseGarageLayout };
export type { GarageLayout };
export const GARAGE_LAYOUTS: readonly { id: GarageLayout; label: string }[] = [
  { id: "compact", label: "Compact" },
  { id: "detailed", label: "Detailed" },
];

type LayoutStorage = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): LayoutStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function layoutSaveStorage(storage: LayoutStorage): SaveStorage {
  return {
    getItem: (key) => storage.getItem(key),
    setItem: (key, value) => storage.setItem(key, value),
    removeItem: (key) => {
      const remove = (storage as Partial<Pick<Storage, "removeItem">>).removeItem;
      if (typeof remove === "function") remove.call(storage, key);
    },
  };
}

export function readGarageLayout(storage: LayoutStorage | null = defaultStorage()): GarageLayout {
  if (!storage) return DEFAULT_GARAGE_LAYOUT;
  return readSlot(garageLayoutSlot, layoutSaveStorage(storage)).value;
}

export function writeGarageLayout(layout: GarageLayout, storage: LayoutStorage | null = defaultStorage()): boolean {
  if (!storage) return false;
  return writeSlot(garageLayoutSlot, layout, layoutSaveStorage(storage)).ok;
}

let layoutCache: GarageLayout | null = null;
const layoutListeners = new Set<() => void>();

function layoutSnapshot(): GarageLayout {
  if (layoutCache === null) layoutCache = readGarageLayout();
  return layoutCache;
}

export function setGarageLayout(layout: GarageLayout): void {
  layoutCache = layout;
  writeGarageLayout(layout);
  layoutListeners.forEach((l) => l());
}

export function resetGarageLayoutCache(): void {
  layoutCache = null;
}

function subscribeLayout(fn: () => void) {
  layoutListeners.add(fn);
  const onStorage = (e: StorageEvent) => {
    if (e.key === slotKey(garageLayoutSlot) || e.key === GARAGE_LAYOUT_KEY || e.key === null) {
      layoutCache = null;
      fn();
    }
  };
  window.addEventListener("storage", onStorage);
  return () => {
    layoutListeners.delete(fn);
    window.removeEventListener("storage", onStorage);
  };
}

function useGarageLayout(): GarageLayout {
  return useSyncExternalStore(subscribeLayout, layoutSnapshot, () => DEFAULT_GARAGE_LAYOUT);
}

function GarageLayoutToggle() {
  const layout = useGarageLayout();
  return (
    <div className="garage-layout-toggle" role="group" aria-label="Garage layout">
      {GARAGE_LAYOUTS.map((l) => (
        <button key={l.id} type="button" className={`chip ${layout === l.id ? "chip-on" : ""}`} aria-pressed={layout === l.id} onClick={() => setGarageLayout(l.id)}>
          {l.label}
        </button>
      ))}
    </div>
  );
}

function GarageLayoutList({ children }: { children: React.ReactNode }) {
  const layout = useGarageLayout();
  return (
    <ul className="garage-grid grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-label="Vehicles" data-layout={layout}>
      {children}
    </ul>
  );
}

function GarageCardBody({ vehicle: v, cruise, best }: { vehicle: GarageVehicle; cruise: boolean; best: number | null }) {
  const [expanded, setExpanded] = useState(false);
  const panelId = `garage-details-${v.id}`;
  return (
    <div className="vehicle-body" data-expanded={expanded ? "true" : "false"}>
      <p className="vehicle-character mt-1 text-sm text-zinc-400">{v.character}</p>
      <p className="vehicle-key-spec">{v.powerHp.toLocaleString("en-US")} hp</p>
      <div className="mt-auto">
        <div className="vehicle-specs">
          <GarageSpecRow vehicle={v} cruise={cruise} best={best} />
        </div>
        <div className="mt-3">
          <button
            type="button"
            className="card-btn w-full justify-between border border-white/10 text-xs font-medium"
            aria-label={`Details for ${v.name}`}
            aria-expanded={expanded}
            aria-controls={panelId}
            onClick={() => setExpanded((open) => !open)}
          >
            Details
            <span aria-hidden>{expanded ? "−" : "+"}</span>
          </button>
          <div id={panelId} hidden={!expanded} className="relative z-2 cursor-auto pt-3 text-sm text-zinc-400">
            <p>{v.description}</p>
            <dl className="vehicle-detail-specs mt-3 grid grid-cols-1 gap-2 text-xs sm:grid-cols-2 sm:gap-3">
              <div className="min-w-0"><dt className="text-[var(--text-muted)]">Engine</dt><dd className="break-words text-zinc-200">{v.layout}</dd></div>
              <div className="min-w-0"><dt className="text-[var(--text-muted)]">Displacement</dt><dd className="break-words text-zinc-200">{v.displacement}</dd></div>
              <div className="min-w-0"><dt className="text-[var(--text-muted)]">Power</dt><dd className="text-zinc-200">{v.powerHp.toLocaleString("en-US")} hp</dd></div>
              <div className="min-w-0"><dt className="text-[var(--text-muted)]">Redline</dt><dd className="text-zinc-200">{v.redlineRpm.toLocaleString("en-US")} rpm</dd></div>
            </dl>
          </div>
        </div>
      </div>
    </div>
  );
}

function GarageSpecRow({ vehicle: v, cruise, best }: { vehicle: GarageVehicle; cruise: boolean; best: number | null }) {
  if (cruise) {
    const assists = [v.cruise.abs && "ABS", v.cruise.tc && "TC", v.cruise.esc && "ESC"].filter(Boolean).join(" · ");
    return (
      <dl className="spec-row grid-cols-[auto_auto_minmax(0,1fr)]! gap-2!">
        <div><dt>Drive</dt><dd>{v.cruise.drive.toUpperCase()}</dd></div>
        <div><dt>{v.category === "Formula 1" ? "Race weight" : "Kerb weight"}</dt><dd>{v.cruise.kg.toLocaleString("en-US")} kg</dd></div>
        <div><dt>Factory assists</dt><dd>{assists || "None"}</dd></div>
      </dl>
    );
  }
  return (
    <dl className="spec-row gap-2!">
      <div className="min-w-0"><dt>Engine</dt><dd>{v.layout}</dd></div>
      <div><dt>Redline</dt><dd>{v.redlineRpm.toLocaleString("en-US")} rpm</dd></div>
      <div><dt>¼ mile PB</dt><dd>{best === null ? "—" : `${(best / 1000).toFixed(best < 10000 ? 3 : 2)} s`}</dd></div>
    </dl>
  );
}

/**
 * `base` is where a card goes: the playground's drive screen, or another mode's. `betaBikes`
 * marks the bikes as still in beta there (Cruise).
 */
export function GarageGrid({ vehicles, base = "/drive", betaBikes = false }: { vehicles: GarageVehicle[]; base?: string; betaBikes?: boolean }) {
  const [chosenFilter, setFilter] = useState<Filter>("all");
  const [sort, setSort] = useState<Sort>("featured");
  const [query, setQuery] = useState("");
  const [previewState, setPreviewState] = useState<{ id: string; state: PreviewState } | null>(null);
  const previewOwner = useRef(null);
  const favourites = useStoredList("favourites");
  const recentIds = useStoredList("recent");
  const [controlsOpen, setControlsOpen] = useState(false);
  const [quarterMileBests, setQuarterMileBests] = useState<Record<string, number | null>>({});
  const cruise = base === "/cruise";

  useEffect(() => {
    if (cruise) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restore local records after hydration
    setQuarterMileBests(Object.fromEntries(vehicles.map((v) => [v.id, readQuarterMileBest(v.id)])));
  }, [cruise, vehicles]);
  const filter: Filter = chosenFilter;
  const searchRef = useRef<HTMLInputElement>(null);
  const router = useRouter();

  const byId = useMemo(() => new Map(vehicles.map((v) => [v.id, v])), [vehicles]);
  const recent = recentIds.map((id) => byId.get(id)).filter((v): v is GarageVehicle => Boolean(v));

  const shown = applyGarageControls(vehicles, { filter, sort, query, favourites });

  // "/" focuses search, Esc clears it
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "/" && !(e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement)) {
        e.preventDefault();
        searchRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => () => stopPreview(previewOwner, false), []);

  const go = (v: GarageVehicle, via: string) => {
    stopPreview(previewOwner);
    trackEvent("vehicle_picked", { vehicle: v.id, via });
    router.push(vehicleHref(base, v.id));
  };
  const random = () => {
    const target = surpriseTarget(shown, vehicles);
    if (target) go(target, "random");
  };
  const preview = (v: GarageVehicle) => {
    if (!v.preview) return;
    const started = playPreview(previewOwner, v.id, v.base, v.preview, (state) => {
      setPreviewState(state.status === "ready" ? null : { id: v.id, state });
    });
    if (started) trackEvent("sound_preview", { vehicle: v.id });
  };

  const chips: { id: Filter; label: string; n: number }[] = [
    ...FILTERS.map((f) => ({ id: f.id as Filter, label: f.label, n: vehicles.filter(f.test).length })),
    { id: "favourites" as Filter, label: "Favourites", n: favourites.filter((id) => byId.has(id)).length },
  ];

  return (
    <>
      {recent.length > 0 && (
        <section className="mb-8" aria-label="Recently driven">
          <h2 className="mb-3 text-sm font-semibold text-zinc-400">Jump back in</h2>
          <ul className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0">
            {recent.map((v) => (
              <li key={v.id} className="shrink-0">
                <Link
                  href={vehicleHref(base, v.id)}
                  onClick={() => {
                    stopPreview(previewOwner);
                    trackEvent("vehicle_picked", { vehicle: v.id, via: "recent" });
                  }}
                  className="recent-pill"
                  style={{ "--accent": v.accent } as React.CSSProperties}
                >
                  <span className="h-2 w-2 rounded-full bg-[var(--accent)]" aria-hidden />
                  {v.name}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="garage-toolbar sticky top-0 z-20 -mx-4 mb-6 space-y-3 px-4 py-3">
        <div className="garage-toolbar-main flex items-center gap-2">
          <label className="search">
            <SearchIcon />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  setQuery("");
                  e.currentTarget.blur();
                } else if (e.key === "Enter") {
                  const target = searchEnterTarget(shown);
                  if (target) go(target, "search");
                }
              }}
              placeholder="Search Ferrari, V12, turbo, 1998…"
              aria-label="Search vehicles"
              className="min-w-0 flex-1 bg-transparent outline-none placeholder:text-[var(--text-muted)]"
            />
            {query ? (
              <button type="button" onClick={() => setQuery("")} className="text-zinc-400 hover:text-white" aria-label="Clear search">
                ✕
              </button>
            ) : (
              <kbd className="keycap hidden pointer-fine:inline-block">/</kbd>
            )}
          </label>
          <button type="button" onClick={random} className="chip shrink-0 gap-2" title="Jump into a random machine" aria-label="Surprise me: random vehicle">
            <DiceIcon />
            <span className="hidden md:inline">Surprise me</span>
          </button>
        </div>
        <div className="garage-controls" data-open={controlsOpen ? "true" : "false"}>
          <button
            type="button"
            className="garage-controls-summary"
            aria-expanded={controlsOpen}
            aria-controls="garage-controls-panel"
            onClick={() => setControlsOpen((o) => !o)}
          >
            <span>Filter and sort</span>
            <span className="garage-controls-active">{chips.find((f) => f.id === filter)?.label}</span>
          </button>
          <div className="garage-controls-panel" id="garage-controls-panel">
            <div className="no-scrollbar garage-filter-list" role="group" aria-label="Filter vehicles">
              {chips.map((f) => {
                const on = filter === f.id;
                return (
                  <button key={f.id} type="button" aria-pressed={on} onClick={() => setFilter(f.id)} className={`chip shrink-0 ${on ? "chip-on" : ""}`}>
                    {f.label}
                    <span className={`chip-count ${on ? "text-black/60" : "text-[var(--text-muted)]"}`}>{f.n}</span>
                  </button>
                );
              })}
            </div>
            <label className="select garage-sort">
              <span className="sr-only">Sort by</span>
              <select value={sort} onChange={(e) => setSort(e.target.value as Sort)} aria-label="Sort vehicles">
                {SORT_OPTIONS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
        <div className="garage-status-row">
          <p className="garage-count" role="status" aria-live="polite" data-testid="garage-count">
            {resultCountLabel(shown.length, vehicles.length)}
          </p>
          <GarageLayoutToggle />
        </div>
      </div>

      <SaveNotice />
      {shown.length === 0 ? (
        <div className="grid place-items-center rounded-2xl border border-dashed border-white/10 py-16 text-center text-zinc-400">
          {filter === "favourites" && !favourites.length && !query.trim() ? (
            <>
              <p>No favourites yet.</p>
              <p className="mt-1 text-sm text-[var(--text-muted)]">Tap the heart on a card to keep it here.</p>
            </>
          ) : query.trim() ? (
            <p>No machines match “{query}”.</p>
          ) : (
            <p>No machines in this filter.</p>
          )}
          <button
            type="button"
            className="chip garage-empty-reset mt-4"
            onClick={() => {
              setQuery("");
              setFilter("all");
            }}
          >
            Show everything
          </button>
        </div>
      ) : (
        <GarageLayoutList>
          {shown.map((v, i) => {
            const fav = favourites.includes(v.id);
            const status = previewState?.id === v.id ? previewState.state.status : "ready";
            const isPlaying = status === "playing";
            const isLoading = status === "loading";
            const label = isPlaying ? "Revving" : isLoading ? "Loading…" : status === "retry" ? "Retry" : "Hear it";
            const action = isPlaying ? `Stop ${v.name} preview`
              : isLoading ? `Cancel loading ${v.name} preview`
              : status === "retry" ? `Retry ${v.name} preview`
              : `Hear ${v.name} rev`;
            return (
              <li key={v.id} className="card-enter" style={{ animationDelay: `${Math.min(i, 12) * 30}ms` }}>
                <article
                  style={accentVars(v.accent, "garage") as React.CSSProperties}
                  className="vehicle-card group"
                  data-playing={isPlaying ? "1" : undefined}
                >
                  <div className="relative flex items-center gap-2">
                    <span className="vehicle-meta truncate text-xs text-[var(--text-muted)]">{[v.year, v.make ?? v.category].filter(Boolean).join(" ")}</span>
                    <span className="ml-auto flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        className="card-btn"
                        aria-pressed={fav}
                        aria-label={fav ? `Remove ${v.name} from favourites` : `Add ${v.name} to favourites`}
                        title={fav ? "Remove from favourites" : "Add to favourites"}
                        onClick={() => {
                          const on = toggleFavourite(v.id);
                          trackEvent("favourite", { vehicle: v.id, on: on ? 1 : 0 });
                        }}
                      >
                        <HeartIcon on={fav} />
                      </button>
                    </span>
                  </div>
                  <div className="vehicle-art relative my-1">
                    {v.card ? (
                      <VehicleArtImage
                        src={v.card}
                        kind={v.silhouette}
                        loading={i < 3 ? "eager" : "lazy"}
                        imageClassName="vehicle-render"
                        silhouetteClassName="vehicle-silhouette vehicle-fallback absolute inset-0 h-full w-full"
                      />
                    ) : (
                      <Silhouette kind={v.silhouette} accent="#a1a1aa" className="vehicle-silhouette relative h-24 w-full" />
                    )}
                    {isPlaying && v.preview && (
                      <span className="card-revs" style={{ "--idle": v.preview.idleRpm / v.preview.revRpm } as React.CSSProperties} aria-hidden />
                    )}
                    {v.preview && (
                      <button
                        type="button"
                        className="card-btn preview-btn"
                        data-status={status}
                        aria-pressed={isPlaying || isLoading}
                        aria-label={action}
                        title={action}
                        onClick={() => preview(v)}
                      >
                        {isPlaying ? <Bars /> : !isLoading && <PlayIcon />}
                        <span className="preview-label text-[11px] font-semibold">{label}</span>
                      </button>
                    )}
                  </div>
                  <h2 className="vehicle-name text-lg font-semibold text-white">
                    <Link
                      href={vehicleHref(base, v.id)}
                      onClick={() => {
                        stopPreview(previewOwner);
                        trackEvent("vehicle_picked", { vehicle: v.id });
                      }}
                      className="card-link inline-flex items-center gap-1.5 outline-none"
                    >
                      {v.name}
                      {betaBikes && v.type === "bike" && (
                        <span className="beta-tag" title="Bikes are in beta here: their riding and models are still being tuned">
                          Beta
                        </span>
                      )}
                      <svg viewBox="0 0 16 16" className="card-go h-4 w-4 text-zinc-500" aria-hidden>
                        <path d="M5 3l5 5-5 5" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    </Link>
                  </h2>
                  <GarageCardBody vehicle={v} cruise={cruise} best={quarterMileBests[v.id] ?? null} />
                </article>
              </li>
            );
          })}
        </GarageLayoutList>
      )}
    </>
  );
}

function DiceIcon() {
  return (
    <svg viewBox="0 0 20 20" className="h-4 w-4" aria-hidden>
      <rect x="2.5" y="2.5" width="15" height="15" rx="3.5" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="7" cy="7" r="1.4" fill="currentColor" />
      <circle cx="13" cy="13" r="1.4" fill="currentColor" />
      <circle cx="10" cy="10" r="1.4" fill="currentColor" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 20 20" className="h-4 w-4 shrink-0 text-zinc-500" aria-hidden>
      <circle cx="9" cy="9" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
      <path d="M13.2 13.2L17 17" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

function HeartIcon({ on }: { on: boolean }) {
  return (
    <svg viewBox="0 0 20 20" className="h-4 w-4" aria-hidden>
      <path
        d="M10 16.5s-6.5-3.9-6.5-8.6A3.6 3.6 0 0110 5.6a3.6 3.6 0 016.5 2.3c0 4.7-6.5 8.6-6.5 8.6z"
        fill={on ? "currentColor" : "none"}
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg viewBox="0 0 20 20" className="h-3.5 w-3.5" aria-hidden>
      <path d="M6 4.5v11l9-5.5z" fill="currentColor" />
    </svg>
  );
}

/** Little animated equaliser shown while a preview plays. */
function Bars() {
  return (
    <span className="eq" aria-hidden>
      <span />
      <span />
      <span />
    </span>
  );
}
