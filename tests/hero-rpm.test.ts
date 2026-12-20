import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BLIP, blipRpm } from "../lib/audio/preview";
import { HeroRev, redlineStart, rpmReading, tachFill, tachMax } from "../components/HeroRev";

const car = {
  id: "supra_mk4",
  name: "Toyota Supra",
  type: "car" as const,
  description: "",
  character: "Smooth straight-six torque.",
  cruise: { drive: "rwd" as const, kg: 1570, abs: true, tc: true, esc: false },
  engineType: "Inline-6",
  category: "Sports",
  layout: "Inline-6",
  displacement: "3.0L",
  powerHp: 326,
  redlineRpm: 6800,
  accent: "#fb923c",
  silhouette: "sport" as const,
  turbo: true,
  recorded: true,
  card: "/vehicles/supra_mk4/card.webp",
  base: "/vehicles/supra_mk4",
  preview: { idle: "sounds/idle.ogg", idleRpm: 1060, rev: "sounds/rev.ogg", revRpm: 6500 },
  driveHref: "/cruise/supra_mk4",
};

const skyline = {
  ...car,
  id: "skyline_r34",
  name: "Nissan Skyline GT-R",
  engineType: "Inline-6",
  layout: "Inline-6",
  displacement: "2.6L",
  powerHp: 276,
  redlineRpm: 8000,
  card: "/vehicles/skyline_r34/card.webp",
  base: "/vehicles/skyline_r34",
  preview: { idle: "sounds/idle.ogg", idleRpm: 1232, rev: "sounds/rev.ogg", revRpm: 7500 },
  driveHref: "/cruise/skyline_r34",
};

const html = renderToStaticMarkup(createElement(HeroRev, { cars: [car] }));
const skylineHtml = renderToStaticMarkup(createElement(HeroRev, { cars: [skyline] }));

/** Just the mobile bar's markup, so a match cannot come from the desktop dial. */
function mobileSection(markup: string): string {
  const start = markup.indexOf('class="hero-mobile-tach"');
  const end = markup.indexOf('class="hero-meta"');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return markup.slice(start, end);
}

describe("the mobile tach's scale", () => {
  it("ends the bar on the next thousand above the redline", () => {
    expect(tachMax(6800)).toBe(8000);
    expect(tachMax(7000)).toBe(8000);
    expect(tachMax(7500)).toBe(8000);
    expect(tachMax(8000)).toBe(9000);
    expect(tachMax(12000)).toBe(13000);
    expect(tachMax(0)).toBe(1000);
  });

  it("normalizes an rpm to the bar's width", () => {
    expect(tachFill(0, 8000)).toBe(0);
    expect(tachFill(2000, 8000)).toBe(0.25);
    expect(tachFill(4000, 8000)).toBe(0.5);
    expect(tachFill(8000, 8000)).toBe(1);
    expect(tachFill(850, 8000)).toBeCloseTo(0.10625);
  });

  it("keeps every reading inside the bar, however odd the input", () => {
    for (const rpm of [-5000, -1, 0, 1, 850, 6800, 8000, 9000, 20000, Number.NaN, Number.POSITIVE_INFINITY]) {
      const fill = tachFill(rpm, 8000);
      expect(Number.isFinite(fill)).toBe(true);
      expect(fill).toBeGreaterThanOrEqual(0);
      expect(fill).toBeLessThanOrEqual(1);
    }
    expect(tachFill(850, 8000)).toBeLessThan(tachFill(6800, 8000));
    expect(tachFill(6800, 8000)).toBeLessThan(tachFill(8000, 8000));
  });

  it("places the redline before the end of the bar for any car", () => {
    for (const redline of [900, 3000, 6800, 7500, 9000, 12500, 15000]) {
      const max = tachMax(redline);
      const start = redlineStart(redline, max);
      expect(start).toBeGreaterThan(0);
      expect(start).toBeLessThan(1);
    }
    expect(redlineStart(6800, tachMax(6800))).toBeCloseTo(0.85);
    expect(redlineStart(4000, 8000)).toBeLessThan(redlineStart(6800, 8000));
  });

  it("treats a missing scale as an empty bar", () => {
    expect(tachFill(4000, 0)).toBe(0);
    expect(tachFill(4000, Number.NaN)).toBe(0);
  });
});

describe("the rpm readout", () => {
  it("keeps the mobile reading exact when idle is not a multiple of 50", () => {
    expect(rpmReading(1060, tachMax(6800)).mobile).toBe("1,060");
    expect(rpmReading(1232, tachMax(8000)).mobile).toBe("1,232");
  });

  it("leaves the desktop dial on its 50 rpm graduations", () => {
    expect(rpmReading(1060, tachMax(6800)).dial).toBe("1,050");
    expect(rpmReading(1232, tachMax(8000)).dial).toBe("1,250");
    expect(rpmReading(850, tachMax(6800)).dial).toBe("850");
  });

  it("resets to the exact idle reading once the blip has finished", () => {
    for (const preview of [car.preview, skyline.preview]) {
      const rest = blipRpm(BLIP.end, preview);
      expect(rest).toBe(preview.idleRpm);
      expect(rpmReading(rest, tachMax(6800)).mobile).toBe(Math.round(preview.idleRpm).toLocaleString("en-US"));
      expect(rpmReading(rest, tachMax(6800)).fill).toBeCloseTo(tachFill(preview.idleRpm, tachMax(6800)));
    }
  });

  it("keeps the needle and the bar inside their bounds at any rpm", () => {
    for (const rpm of [-5000, 0, 1, 1060, 6800, 8000, 9000, 20000, Number.NaN, Number.POSITIVE_INFINITY]) {
      const reading = rpmReading(rpm, 8000);
      expect(reading.fill).toBeGreaterThanOrEqual(0);
      expect(reading.fill).toBeLessThanOrEqual(1);
      expect(Number.isFinite(reading.angle)).toBe(true);
    }
  });
});

describe("the mobile tach markup", () => {
  it("renders the bar with an accurate idle readout and the car's spec line", () => {
    const mobile = mobileSection(html);
    expect(mobile).toContain('class="hero-mobile-tach-track"');
    expect(mobile).toContain('class="hero-mobile-tach-fill"');
    expect(mobile).toContain('class="hero-mobile-tach-zone"');
    expect(mobile).toContain('class="hero-mobile-tach-mark"');
    expect(mobile).toMatch(/<span>1,060<\/span> rpm/);
    expect(mobile).not.toMatch(/<span>1,050<\/span> rpm/);
    expect(mobile).toContain("3.0L · Inline-6 · 326 hp");
  });

  it("shows a non-multiple-of-50 idle exactly, not rounded to the nearest 50", () => {
    const mobile = mobileSection(skylineHtml);
    expect(mobile).toMatch(/<span>1,232<\/span> rpm/);
    expect(mobile).not.toMatch(/<span>1,250<\/span> rpm/);
    expect(mobile).toContain("2.6L · Inline-6 · 276 hp");
  });

  it("puts the redline zone and marker at the same bounded spot", () => {
    const lefts = [...html.matchAll(/hero-mobile-tach-(?:zone|mark)" style="left:([\d.]+)%"/g)].map((m) => Number(m[1]));
    expect(lefts).toHaveLength(2);
    expect(lefts[0]).toBe(lefts[1]);
    expect(lefts[0]).toBeGreaterThan(0);
    expect(lefts[0]).toBeLessThan(100);
    expect(lefts[0]).toBeCloseTo(redlineStart(car.redlineRpm, tachMax(car.redlineRpm)) * 100, 2);
  });

  it("sits under the car and above the controls", () => {
    const tach = html.indexOf('class="hero-mobile-tach"');
    expect(tach).toBeGreaterThan(html.indexOf('class="hero-stage"'));
    expect(tach).toBeLessThan(html.indexOf('class="hero-meta"'));
    expect(tach).toBeLessThan(html.indexOf('class="hero-actions"'));
  });

  it("leaves the desktop tachometer in place", () => {
    expect(html).toContain('class="hero-dash"');
    expect(html).toContain('class="hero-tach"');
    expect(html).toContain('class="hero-tach-red"');
    expect(html).toContain('class="hero-rpm"');
    expect(html).toContain("Rev it");
    expect(html).toContain("Cruise this car");
  });
});
