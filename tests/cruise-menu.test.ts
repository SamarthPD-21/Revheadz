import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SettingsPanel } from "../components/cruise/SettingsPanel";
import { JourneyPanel } from "../components/cruise/JourneyPanel";
import { DEFAULTS, PRESETS, type Settings } from "../components/cruise/settings";
import { migrateJourney, newDrive } from "../lib/cruise/journey";

function menu(patch: Partial<Settings> = {}, weatherNow = "light rain") {
  return renderToStaticMarkup(createElement(SettingsPanel, {
    settings: { ...DEFAULTS, ...patch },
    update: () => undefined,
    fps: { now: 60, screen: 120 },
    renderScale: 0.75,
    accent: "#78d6c4",
    car: { name: "Test car", aids: { abs: true, tc: false, esc: false } },
    onClose: () => undefined,
    carPicker: "Car picker",
    instruments: "Driving instruments",
    hour: 12.5,
    weatherNow,
    road: 42,
    muted: false,
    onMute: () => undefined,
    onNewRoad: () => undefined,
  }));
}

describe("cruise menu", () => {
  it("provides live road details inside the journey menu for compact layouts", () => {
    const html = renderToStaticMarkup(createElement(JourneyPanel, {
      journey: migrateJourney(null),
      drive: newDrive("Test car"),
      carId: "test-car",
      current: { time: "12:30", weather: "Clear", trip: "3.2 km", pace: "80 km/h" },
      onAccent: () => undefined,
    }));
    expect(html).toContain('class="journey-stats cruise-menu-live-stats" aria-label="Current road"');
    for (const value of ["12:30", "Clear", "3.2 km", "80 km/h"]) expect(html).toContain(value);
  });

  it("calls fixed winter precipitation snow in the summary and picker", () => {
    const html = menu({ season: "winter", weather: "rain" });
    expect(html).toContain("snow · winter");
    expect(menu({ season: "summer", seasonCycle: true, weather: "rain" }, "snow")).toContain("snow · summer");
    expect(menu({ season: "winter", weather: "changing" })).toContain("Changing · light snow");
    expect(html).toContain('aria-pressed="true">Snow');
    expect(menu({ season: "summer", weather: "rain" })).toContain("rain · summer");
  });

  it("offers fixed seasons and a slow year alongside weather", () => {
    const html = menu({ season: "winter", seasonCycle: true });
    expect(html).toContain("Time &amp; weather");
    expect(html).toContain("Let seasons pass");
    for (const season of ["Spring", "Summer", "Autumn", "Winter"]) expect(html).toContain(season);
    expect(html).toContain('aria-pressed="true">Winter');
  });

  it("keeps every settings control in one named dialog with folded details", () => {
    const html = menu();
    expect(html).toContain('<dialog');
    expect(html).toContain('aria-labelledby="cruise-menu-title"');
    expect(html).toContain('aria-modal="true"');
    expect(html.match(/name="cruise-tile"/g)).toHaveLength(7);
    for (const tile of ["Journey", "Car", "Time &amp; weather", "Camera", "Sound", "Graphics", "Instruments"]) {
      expect(html).toContain(`<summary><span>${tile}</span>`);
    }
    expect(html).toContain("CRUISE / PAUSED");
    expect(html).toContain('title="Resume drive (Esc / O)"');
    for (const group of ["Gearbox", "Steering", "Driver aids", "Time of day", "Weather", "Season", "Camera", "Quality preset", "Resolution", "Frame rate", "Render distance", "Trees and grass", "Shadows"]) {
      expect(html).toContain(`role="group" aria-label="${group}"`);
    }
    for (const label of ["Field of view", "Engine volume", "Wind and rain volume", "ABS", "Traction control", "Stability control"]) {
      expect(html).toContain(`aria-label="${label}"`);
    }
    for (const label of ["Autopilot", "Let time pass", "Adaptive resolution", "Show frame rate", "Glow (bloom)", "Clouds", "Mute", "New road", "Resume drive"]) {
      expect(html).toContain(label);
    }
    expect(html).not.toContain('role="tab"');
    expect(html).not.toContain('<details open');
    expect(html).toContain("Car picker");
    expect(html).toContain("Instruments");
    expect(html).not.toContain("Driving instruments");
    expect(html).not.toContain("Back to the road");
    expect(html).not.toContain(">Fullscreen<");
  });

  it("puts Changing first and describes its current weather", () => {
    const html = menu();
    expect(html).toContain("Changing · light rain");
    const row = html.slice(html.indexOf('aria-label="Weather"'));
    expect(row.indexOf(">Changing</button>")).toBeLessThan(row.indexOf(">Clear</button>"));
    expect(menu({ weather: "fog" })).not.toContain("Changing · light rain");
  });

  it("uses the shared presets and shows custom graphics without choosing a false preset", () => {
    for (const preset of PRESETS) {
      const html = menu(preset.q);
      expect(html).toContain(`aria-pressed="true" title="${preset.title}">${preset.label}</button>`);
    }
    expect(menu({ ...PRESETS[0].q, distance: "extreme", shadows: "high" })).toContain('cruise-hint">Custom');
  });

  it("reflects factory aids until custom aids are selected", () => {
    const factory = menu();
    expect(factory).toMatch(/aria-label="ABS" aria-pressed="true" disabled/);
    expect(factory).toMatch(/aria-label="Traction control" aria-pressed="false" disabled/);
    const custom = menu({ aidsAsBuilt: false, aids: { abs: false, tc: true, esc: true } });
    expect(custom).toMatch(/aria-label="ABS" aria-pressed="false">/);
    expect(custom).toMatch(/aria-label="Traction control" aria-pressed="true">/);
  });
});
