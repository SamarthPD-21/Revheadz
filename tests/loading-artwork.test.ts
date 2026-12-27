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

/** The complete scene above the readout, including the road and lamp. */
const roadScene = (html: string) => html.match(/<div class="stage-road"[\s\S]*?(?=<div class="stage-info">)/)?.[0];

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
    expect(html).toContain(`<p class="stage-name">${mustang.name}</p>`);
    expect(html).toContain('role="progressbar"');
    expect(html).toContain('aria-valuenow="0"');
    expect(html).toContain('role="status">Getting the 3D road ready');
    expect(html).toContain(">0%</span>");
  });

  it("shows the chosen car while the Playground's code downloads", () => {
    const html = renderToStaticMarkup(createElement(SimulatorLoader, loaderProps(supra)));
    expect(html).toContain('role="status"');
    expect(html).toContain(`src="/vehicles/supra_mk4/card.webp?v=${versions.supra_mk4.card}"`);
    expect(html).toContain(supra.name);
    expect(html).toContain("Loading the Playground");
    expect(html).not.toContain('role="progressbar"');
    expect(html).toContain("1998 · Inline-6 twin-turbo · 320 hp");
  });

  it("leaves ignition controls, placeholders and start instructions off every loading screen", () => {
    const car = loadingCarOf(supra);
    for (const node of [
      createElement(DriveLoading),
      createElement(CruiseLoading),
      createElement(CruiseLoadOverlay, { share: 0.42, stage: "Bringing the car out" }),
      createElement(CruiseLoadOverlay, { share: 1, stage: "Almost ready", out: true }),
    ]) {
      const html = within(car, node);
      expect(html).not.toMatch(/<button|role="button"|ignition|drive-start|stage-hint|press I|\bstart\b/i);
      expect(html).toContain('role="status"');
      for (const layer of ["stage-horizon", "stage-verge", "stage-asphalt"]) {
        expect(html).toContain(`class="${layer}"`);
      }
    }
  });

  it.each([
    ["supra_mk4", "right"], ["panigale_v4", "right"], ["ferrari_f2004", "left"], ["gp_racer", "left"],
  ])("matches the direction of the %s card and its fallback", (id, facing) => {
    const car = loadingCarOf(vehicle(id));
    for (const art of [car.art, null]) {
      expect(within({ ...car, art }, createElement(DriveLoading))).toContain(`data-facing="${facing}" aria-hidden="true"`);
    }
  });

  it("keeps the outline in place until the picture has decoded", () => {
    const html = within(loadingCarOf(supra), createElement(DriveLoading));
    expect(html).toMatch(/<svg[^>]*class="stage-art-shape"/);
    expect(html).toContain('data-art-state="loading"');
    expect(html).not.toContain("art-silhouette-hidden");
  });

  it("masks the passing light with the same versioned card as the picture", () => {
    const car = loadingCarOf(supra);
    const html = within(car, createElement(DriveLoading));
    const lamp = html.match(/<span class="stage-lamp"[^>]*>/)?.[0];
    expect(lamp).toContain(`mask-image:url(&quot;${car.art}&quot;)`);
    expect(html.match(/<img /g)).toHaveLength(1);
  });

  it("falls back to the outline alone when there is no picture", () => {
    const car = loadingCarOf({ id: "no_such_car", name: "Shed Special", ui: supra.ui });
    for (const html of [within(car, createElement(DriveLoading)), within(car, createElement(CruiseLoading))]) {
      expect(html).toMatch(/<div class="stage-art"><svg[^>]*class="stage-art-shape"/);
      expect(html).not.toContain("<img");
      expect(html).not.toContain("stage-lamp");
      expect(html).toContain("stage-asphalt");
      expect(html).toContain("Shed Special");
    }
  });

  it("draws the same car in the same box from the code download to the road loading", () => {
    const car = loadingCarOf(supra);
    const before = within(car, createElement(CruiseLoading));
    const after = within(car, createElement(CruiseLoadOverlay, { name: supra.name, share: 0.42, stage: "Bringing the car out" }));
    expect(roadScene(before)).toBeDefined();
    expect(roadScene(after)).toBe(roadScene(before));
    expect(after).toContain('aria-valuenow="42"');
    expect(after).toContain(">42%</span>");
    expect(after).toContain("scaleX(0.42)");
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
