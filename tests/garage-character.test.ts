import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { specOf } from "../lib/cruise/specs";
import { vehicles } from "../lib/vehicles";
import { VEHICLE_CHARACTERS } from "../lib/vehicles/character";
import { garageList } from "../lib/vehicles/garage";
import { GarageGrid, parseQuarterMileBest, readQuarterMileBest } from "../components/GarageGrid";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("../lib/garageStore", () => ({ toggleFavourite: vi.fn(), useStoredList: () => [] }));

const garage = garageList();

describe("garage character and specifications", () => {
  it("provides a distinct complete line for every registry vehicle", () => {
    expect(garage).toHaveLength(35);
    expect(Object.keys(VEHICLE_CHARACTERS).sort()).toEqual(vehicles.map((v) => v.id).sort());
    expect(new Set(garage.map((v) => v.character)).size).toBe(garage.length);
    for (const v of garage) {
      expect(v.character.length).toBeGreaterThan(25);
      expect(v.character.length).toBeLessThanOrEqual(90);
      expect(v.character).toMatch(/\.$/);
      expect(v.character).not.toMatch(/\.{3}|…/);
    }
  });

  it("preserves descriptions and engine data and derives Cruise data from its specifications", () => {
    for (const v of vehicles) {
      const card = garage.find((g) => g.id === v.id)!;
      const { drive, kg, abs, tc, esc } = specOf(v);
      expect(card.cruise).toEqual({ drive, kg, abs, tc, esc });
      expect(card.description).toBe(v.description);
      expect(card.layout).toBe(v.ui.layout);
      expect(card.displacement).toBe(v.ui.displacement);
      expect(card.powerHp).toBe(v.ui.powerHp);
      expect(card.redlineRpm).toBe(v.engine.redlineRpm);
    }
  });

  it("shows mode-specific rows on all cards and retains the full details disclosure", () => {
    const playground = renderToStaticMarkup(createElement(GarageGrid, { vehicles: garage }));
    const cruise = renderToStaticMarkup(createElement(GarageGrid, { vehicles: garage, base: "/cruise", betaBikes: true }));
    expect(playground.match(/<dt>¼ mile PB<\/dt>/g)).toHaveLength(35);
    expect(playground.match(/<dt>Redline<\/dt>/g)).toHaveLength(35);
    expect(playground).not.toContain("<dt>Factory assists</dt>");
    expect(cruise.match(/<dt>Factory assists<\/dt>/g)).toHaveLength(35);
    expect(cruise.match(/<dt>(Kerb|Race) weight<\/dt>/g)).toHaveLength(35);
    expect(cruise).not.toContain("¼ mile PB");
    expect(cruise.match(/class="beta-tag"/g)).toHaveLength(garage.filter((v) => v.type === "bike").length);
    expect(playground).not.toContain('class="beta-tag"');
    for (const v of garage) {
      for (const page of [playground, cruise]) {
        const html = page.match(new RegExp(`<article[^>]*>(?:(?!<article)[\\s\\S])*?id="garage-details-${v.id}"[\\s\\S]*?</article>`))?.[0];
        expect(html).toBeDefined();
        expect(html).toContain(`aria-controls="garage-details-${v.id}"`);
        expect(html).toContain("aria-expanded=\"false\"");
        expect(html).toContain(`id="garage-details-${v.id}" hidden=""`);
        expect(html).not.toContain("line-clamp");
      }
    }
  });
});

describe("quarter-mile personal bests", () => {
  it("reads the existing split format in milliseconds", () => {
    expect(parseQuarterMileBest('{"1/4":{"ms":12345.6,"kmh":189},"top":{"ms":0,"kmh":220}}')).toBe(12345.6);
    expect(parseQuarterMileBest('{"1/4":{"ms":9876}}')).toBe(9876);
  });

  it.each([null, "", "{", "null", "[]", "{}", '{"1/8":{"ms":6000}}', '{"1/4":null}', '{"1/4":12345}', '{"1/4":{"ms":"12345"}}', '{"1/4":{"ms":0}}', '{"1/4":{"ms":-1}}', '{"1/4":{"ms":1e999}}'])("ignores absent or malformed records (%s)", (raw) => {
    expect(parseQuarterMileBest(raw)).toBeNull();
  });

  it("reads the correct vehicle key and tolerates blocked storage", () => {
    const getItem = vi.fn((key: string) => key === "revheadz:pb:supra_mk4" ? '{"1/4":{"ms":12500}}' : null);
    vi.stubGlobal("localStorage", { getItem });
    try {
      expect(readQuarterMileBest("supra_mk4")).toBe(12500);
      expect(readQuarterMileBest("skyline_r34")).toBeNull();
      expect(getItem).toHaveBeenCalledWith("revheadz:pb:supra_mk4");
      getItem.mockImplementation(() => { throw new Error("Storage blocked"); });
      expect(readQuarterMileBest("supra_mk4")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
