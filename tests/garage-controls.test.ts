import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("../lib/analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("../lib/audio/preview", () => ({ playPreview: vi.fn(), stopPreview: vi.fn() }));
vi.mock("../lib/garageStore", () => ({
  toggleFavourite: vi.fn(() => false),
  useStoredList: () => [],
}));

import {
  applyGarageControls,
  FILTER_LABELS,
  GarageGrid,
  resultCountLabel,
  SORT_OPTIONS,
  type GarageVehicle,
} from "../components/GarageGrid";

function make(id: string, over: Partial<GarageVehicle>): GarageVehicle {
  return {
    id,
    name: id,
    type: "car",
    description: "",
    character: "Responsive engine and rear-wheel drive.",
    cruise: { drive: "rwd", kg: 1400, abs: true, tc: false, esc: false },
    engineType: "V8",
    category: "Sports",
    layout: "V8",
    displacement: "4.0L",
    powerHp: 300,
    redlineRpm: 7000,
    accent: "#fff",
    silhouette: "coupe",
    turbo: false,
    recorded: false,
    card: null,
    base: `/models/${id}`,
    preview: null,
    ...over,
  };
}

const vehicles = [
  make("alpha", { name: "Alpha", powerHp: 500, redlineRpm: 8000, year: "2001", turbo: false }),
  make("bravo", { name: "Bravo", type: "bike", powerHp: 200, redlineRpm: 13000, year: "2020", turbo: true }),
  make("charlie", { name: "Charlie", powerHp: 700, redlineRpm: 6500, year: "2012", turbo: true }),
];

const base = { filter: "all" as const, sort: "featured" as const, query: "", favourites: [] as string[] };
const ids = (list: GarageVehicle[]) => list.map((v) => v.id);

describe("garage controls markup", () => {
  const html = renderToStaticMarkup(createElement(GarageGrid, { vehicles }));

  it("offers every filter, including favourites with no favourites stored", () => {
    for (const label of ["All", "Cars", "Bikes", "Favourites", "Forced induction", "Naturally aspirated"]) {
      expect(html).toContain(label);
    }
    expect(FILTER_LABELS.map((f) => f.id)).toEqual(["all", "car", "bike", "turbo", "na", "favourites"]);
  });

  it("offers all five sort choices", () => {
    expect(SORT_OPTIONS.map((s) => s.label)).toEqual(["Featured", "Most power", "Highest redline", "Newest", "A to Z"]);
    expect((html.match(/<option/g) ?? []).length).toBe(5);
  });

  it("uses a button disclosure, not a details element, and shows a live count", () => {
    expect(html).not.toContain("<details");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('aria-controls="garage-controls-panel"');
    expect(html).toContain('id="garage-controls-panel"');
    expect(html).toMatch(/role="status"[^>]*aria-live="polite"[^>]*>3 machines</);
  });

  it("keeps one set of controls so hidden duplicates never enter the tab order", () => {
    expect((html.match(/aria-label="Sort vehicles"/g) ?? []).length).toBe(1);
    expect((html.match(/aria-label="Filter vehicles"/g) ?? []).length).toBe(1);
  });
});

describe("garage filtering", () => {
  it("filters by type and induction", () => {
    expect(ids(applyGarageControls(vehicles, { ...base, filter: "car" }))).toEqual(["alpha", "charlie"]);
    expect(ids(applyGarageControls(vehicles, { ...base, filter: "bike" }))).toEqual(["bravo"]);
    expect(ids(applyGarageControls(vehicles, { ...base, filter: "turbo" }))).toEqual(["bravo", "charlie"]);
    expect(ids(applyGarageControls(vehicles, { ...base, filter: "na" }))).toEqual(["alpha"]);
  });

  it("filters by favourites and yields nothing when there are none", () => {
    expect(ids(applyGarageControls(vehicles, { ...base, filter: "favourites", favourites: ["charlie"] }))).toEqual(["charlie"]);
    expect(applyGarageControls(vehicles, { ...base, filter: "favourites" })).toEqual([]);
  });

  it("combines filter with search", () => {
    expect(ids(applyGarageControls(vehicles, { ...base, filter: "turbo", query: "charlie" }))).toEqual(["charlie"]);
    expect(applyGarageControls(vehicles, { ...base, filter: "na", query: "charlie" })).toEqual([]);
  });
});

describe("garage sorting", () => {
  it("applies each sort without mutating the input", () => {
    const shuffled = [vehicles[2], vehicles[1], vehicles[0]];
    const order = ["charlie", "bravo", "alpha"];
    expect(ids(applyGarageControls(shuffled, { ...base, sort: "featured" }))).toEqual(order);
    expect(ids(applyGarageControls(shuffled, { ...base, sort: "power" }))).toEqual(["charlie", "alpha", "bravo"]);
    expect(ids(applyGarageControls(shuffled, { ...base, sort: "redline" }))).toEqual(["bravo", "alpha", "charlie"]);
    expect(ids(applyGarageControls(shuffled, { ...base, sort: "year" }))).toEqual(["bravo", "charlie", "alpha"]);
    expect(ids(applyGarageControls(shuffled, { ...base, sort: "name" }))).toEqual(["alpha", "bravo", "charlie"]);
    expect(ids(shuffled)).toEqual(order);
  });
});

describe("garage result count", () => {
  it("reads the total or a subset of it", () => {
    expect(resultCountLabel(3, 3)).toBe("3 machines");
    expect(resultCountLabel(1, 1)).toBe("1 machine");
    expect(resultCountLabel(0, 3)).toBe("0 of 3 machines");
    expect(resultCountLabel(2, 3)).toBe("2 of 3 machines");
  });
});
