import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CarArt } from "../components/CarArt";
import { CruiseLoader } from "../components/cruise/CruiseLoader";
import { CruiseLoading, CruiseLoadOverlay, DriveLoading, LoadingCar, loadingCarOf, type LoadingCarInfo } from "../components/LoadingStage";
import { SimulatorLoader } from "../components/SimulatorLoader";
import versions from "../lib/assets/versions.json";
import { vehicles } from "../lib/vehicles";
import { cardOf } from "../lib/vehicles/garage";
import type { VehicleConfig } from "../lib/vehicles/types";

const vehicle = (id: string): VehicleConfig =>
  JSON.parse(readFileSync(join(__dirname, "..", "public", "vehicles", id, "config.json"), "utf8")) as VehicleConfig;

const supra = vehicle("supra_mk4");
const mustang = vehicle("mustang_gt");

const within = (car: LoadingCarInfo | null, node: ReactNode) =>
  renderToStaticMarkup(createElement(LoadingCar.Provider, { value: car }, node));

/** The fixed box the car is drawn in, as markup. */
const artBox = (html: string) => html.match(/<div class="stage-art"[\s\S]*?<\/svg>(?:<img[^>]*>)?<\/div>/)?.[0];

const loaderProps = (v: VehicleConfig) => ({ vehicle: v, prev: v, next: v, maxKmh: 300, garage: [] });

describe("selected vehicle on the loading screens", () => {
  it("carries the card picture, outline and a short spec line", () => {
    const car = loadingCarOf(supra);
    expect(car).toEqual({
      name: "Toyota Supra MK4",
      accent: supra.ui.accent,
      art: `/vehicles/supra_mk4/card.webp?v=${versions.supra_mk4.card}`,
      silhouette: supra.ui.silhouette,
      meta: "1998 · Inline-6 twin-turbo · 320 hp",
    });
  });

  it("asks for the same picture address in the garage, the playground and the loading screen", () => {
    for (const v of vehicles) {
      const card = cardOf(v);
      expect(card, v.id).toMatch(/\?v=.+$/);
      const drawn = renderToStaticMarkup(createElement(CarArt, { v })).match(/<img[^>]* src="([^"]*)"/)?.[1];
      expect(drawn, v.id).toBe(card);
      expect(loadingCarOf(v).art, v.id).toBe(card);
    }
  });

  it("has no picture for a vehicle without a card and leaves out what it does not know", () => {
    const car = loadingCarOf({ id: "no_such_car", name: "Shed Special", ui: { ...supra.ui, year: undefined } });
    expect(car.art).toBeNull();
    expect(car.meta).toBe("Inline-6 twin-turbo · 320 hp");
  });

  it("shows the chosen car while Cruise's code downloads", () => {
    const html = renderToStaticMarkup(createElement(CruiseLoader, loaderProps(mustang)));
    expect(html).toContain(`src="/vehicles/mustang_gt/card.webp?v=${versions.mustang_gt.card}"`);
    expect(html).not.toContain("/vehicles/supra_mk4/");
    expect(html).toContain(`<p class="cruise-load-car">${mustang.name}</p>`);
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="0"');
    expect(html).toContain('width="720" height="360"');
    expect(html).toContain("stage-loading-ignition");
  });

  it("shows the chosen car while the Playground's code downloads", () => {
    const html = renderToStaticMarkup(createElement(SimulatorLoader, loaderProps(supra)));
    expect(html).toContain('role="status"');
    expect(html).toContain(`src="/vehicles/supra_mk4/card.webp?v=${versions.supra_mk4.card}"`);
    expect(html).toContain(`Getting the ${supra.name} out`);
    expect(html).toContain("1998 · Inline-6 twin-turbo · 320 hp");
    expect(html).toContain("Press I or click Start");
    expect(html).toContain("Tap Start");
  });

  it("keeps the outline in place until the picture has decoded", () => {
    const html = within(loadingCarOf(supra), createElement(DriveLoading));
    expect(html).toMatch(/<svg[^>]*class="stage-art-shape"/);
    expect(html).toContain('data-art-state="loading"');
    expect(html).not.toContain("art-silhouette-hidden");
  });

  it("falls back to the outline alone when there is no picture", () => {
    const car = loadingCarOf({ id: "no_such_car", name: "Shed Special", ui: supra.ui });
    for (const html of [within(car, createElement(DriveLoading)), within(car, createElement(CruiseLoading))]) {
      expect(html).toMatch(/<div class="stage-art" aria-hidden="true"><svg[^>]*class="stage-art-shape"/);
      expect(html).not.toContain("<img");
      expect(html).toContain("Shed Special");
    }
  });

  it("draws the same car in the same box from the code download to the road loading", () => {
    const car = loadingCarOf(supra);
    const before = within(car, createElement(CruiseLoading));
    const after = within(car, createElement(CruiseLoadOverlay, { name: supra.name, share: 0.42, stage: "Bringing the car out" }));
    expect(artBox(before)).toBeDefined();
    expect(artBox(after)).toBe(artBox(before));
    expect(after).toContain('aria-valuenow="42"');
    expect(after).toContain('aria-label="Loading the road, the car and its sounds"');
    expect(after).toContain('role="status">Bringing the car out');
  });

  it("keeps the car, progress and the slow note on screen while assets are still decoding", () => {
    const html = within(loadingCarOf(supra), createElement(CruiseLoadOverlay, { name: supra.name, share: 0.9, stage: "Preparing the first frame", slow: true }));
    expect(html).toContain(`src="/vehicles/supra_mk4/card.webp?v=${versions.supra_mk4.card}"`);
    expect(html).toContain('aria-valuenow="90"');
    expect(html).toContain("Still working.");
  });

  it("still renders the road loading without a selected car", () => {
    const html = within(null, createElement(CruiseLoadOverlay, { name: "Test car", share: 0.5, stage: "Laying the road" }));
    expect(html).not.toContain("stage-art");
    expect(html).toContain("Test car");
    expect(html).toContain('aria-valuenow="50"');
  });
});
