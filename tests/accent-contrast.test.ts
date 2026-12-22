import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ACCENTS } from "../lib/cruise/journey";
import { vehicles } from "../lib/vehicles";
import {
  AA_NON_TEXT,
  AA_TEXT,
  SURFACES,
  accentPalette,
  accentVars,
  composite,
  contrastRatio,
  foregroundOn,
  parseColor,
  pressedFill,
  readableAccent,
  relativeLuminance,
  stack,
  type AccentSurfaces,
  type SurfaceName,
} from "../lib/ui/accentContrast";

const css = readFileSync(join(__dirname, "..", "app", "globals.css"), "utf8");

const factory = vehicles.map((v) => ({ id: v.id, accent: v.ui.accent }));
const earned = ACCENTS.filter((a) => a.color).map((a) => ({ id: `journey:${a.id}`, accent: a.color as string }));
const everyAccent = [...factory, ...earned];
const surfaceNames = Object.keys(SURFACES) as SurfaceName[];

function hue(color: string): number {
  const [r, g, b] = parseColor(color).map((c) => c / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

describe("sRGB luminance and contrast", () => {
  it("matches the WCAG reference points", () => {
    expect(relativeLuminance("#000")).toBe(0);
    expect(relativeLuminance("#ffffff")).toBeCloseTo(1, 10);
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 10);
    expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 10);
    expect(contrastRatio("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
    expect(contrastRatio("#767676", "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#123456", "#123456")).toBe(1);
  });

  it("parses short and long hex and rejects anything else", () => {
    expect(parseColor("#fa0")).toEqual([255, 170, 0]);
    expect(parseColor("#FFAA00cc")).toEqual([255, 170, 0]);
    expect(() => parseColor("orange")).toThrow();
    expect(() => parseColor("#12345")).toThrow();
  });

  it("composites translucent layers over an opaque base", () => {
    expect(composite("#ffffff", 0.5, "#000000")).toBe("#808080");
    expect(composite("#ff0000", 0, "#00ff00")).toBe("#00ff00");
    expect(composite("#ff0000", 1, "#00ff00")).toBe("#ff0000");
    expect(stack("#000000", [["#ffffff", 0.5], ["#ffffff", 0.5]])).toBe("#c0c0c0");
  });

  it("leaves a colour that already passes untouched and lightens one that does not", () => {
    expect(readableAccent("#fde047", ["#121217"], AA_TEXT)).toBe("#fde047");
    const lifted = readableAccent("#1e40af", ["#121217"], AA_TEXT);
    expect(lifted).not.toBe("#1e40af");
    expect(contrastRatio(lifted, "#121217")).toBeGreaterThanOrEqual(AA_TEXT);
    expect(relativeLuminance(lifted)).toBeGreaterThan(relativeLuminance("#1e40af"));
  });
});

describe("accent-filled controls", () => {
  it.each(everyAccent)("$id: the label on an accent fill reaches 4.5:1, idle and pressed", ({ accent }) => {
    const on = foregroundOn(accent);
    expect(contrastRatio(on, accent)).toBeGreaterThanOrEqual(AA_TEXT);
    expect(contrastRatio(on, pressedFill(accent))).toBeGreaterThanOrEqual(contrastRatio(on, accent));
  });

  it("gives the darkest factory colours a light label (Mustang was 1.86:1)", () => {
    const mustang = factory.find((v) => v.id === "mustang_gt");
    expect(mustang).toBeDefined();
    expect(contrastRatio("#10241f", mustang!.accent)).toBeLessThan(AA_TEXT);
    expect(foregroundOn(mustang!.accent)).toBe("#ffffff");
    expect(contrastRatio(accentPalette(mustang!.accent, "cruise").on, mustang!.accent)).toBeGreaterThanOrEqual(AA_TEXT);
  });
});

describe.each(surfaceNames)("%s surfaces", (name) => {
  const surface: AccentSurfaces = SURFACES[name];
  const tint = surface.tint ?? 0;

  it.each(everyAccent)("$id: accent text reaches 4.5:1 and indicators reach 3:1", ({ accent }) => {
    const p = accentPalette(accent, name);
    expect(p.accent).toBe(accent);
    for (const bg of surface.text) {
      expect(contrastRatio(p.text, bg), `text ${p.text} on ${bg}`).toBeGreaterThanOrEqual(AA_TEXT);
      if (tint) expect(contrastRatio(p.text, composite(p.text, tint, bg)), `text ${p.text} on its tint over ${bg}`).toBeGreaterThanOrEqual(AA_TEXT);
    }
    for (const bg of surface.line) {
      expect(contrastRatio(p.line, bg), `line ${p.line} on ${bg}`).toBeGreaterThanOrEqual(AA_NON_TEXT);
    }
  });
});

describe("factory identity", () => {
  it.each(everyAccent)("$id: adjusted colours keep the factory hue", ({ accent }) => {
    const [r, g, b] = parseColor(accent);
    if (Math.max(r, g, b) - Math.min(r, g, b) < 24) return;
    for (const name of surfaceNames) {
      const p = accentPalette(accent, name);
      for (const c of [p.text, p.line]) {
        const d = Math.abs(hue(c) - hue(accent));
        expect(Math.min(d, 360 - d), `${c} from ${accent} on ${name}`).toBeLessThan(8);
      }
    }
  });

  it("keeps the factory colour itself in the root variables", () => {
    for (const { accent } of everyAccent) {
      expect(accentVars(accent, "cruise")["--accent"]).toBe(accent);
      expect(accentVars(accent, "drag", "opp")["--opp"]).toBe(accent);
    }
  });

  it("only lightens what it must: bright factory colours read as they are", () => {
    expect(accentPalette("#c8ff00", "garage").text).toBe("#c8ff00");
    expect(accentPalette("#fde047", "cruise").text).toBe("#fde047");
    expect(accentPalette("#a4d8ed", "cruise").text).toBe("#a4d8ed");
  });

  it("returns the same style object for the same accent, so renders do not allocate", () => {
    expect(accentVars("#1e40af", "garage")).toBe(accentVars("#1e40af", "garage"));
    expect(accentPalette("#1e40af", "drive")).toBe(accentPalette("#1e40af", "drive"));
  });
});

describe("stylesheet wiring", () => {
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`);
    expect(at, selector).toBeGreaterThanOrEqual(0);
    return css.slice(at, css.indexOf("}", at));
  };

  it("muted garage metadata reaches 4.5:1 on every card surface", () => {
    const muted = /--text-muted:\s*(#[0-9a-f]{6});/i.exec(css)?.[1];
    expect(muted).toBeDefined();
    for (const bg of SURFACES.garage.text) expect(contrastRatio(muted!, bg), bg).toBeGreaterThanOrEqual(AA_TEXT);
    expect(rule(".spec-row dt")).toContain("var(--text-muted)");
  });

  it("prints labels on accent fills in the derived foreground", () => {
    expect(rule(".menu-resume")).toContain("color: var(--menu-accent-on)");
    expect(rule(".menu-resume")).not.toContain("#10241f");
    expect(rule(".menu-resume:hover")).toContain("var(--menu-accent-press)");
    expect(rule('.segmented > button[aria-pressed="true"]')).toContain("var(--accent-on");
    expect(rule('.drag-key[data-on="1"] kbd')).toContain("var(--accent-on");
  });

  it("uses the adjusted accent for text, gear labels, outlines and selected states", () => {
    expect(rule('.card-btn[aria-pressed="true"]')).toContain("var(--accent-text");
    expect(rule(".card-btn:focus-visible")).toContain("var(--accent-line");
    expect(rule('.preview-btn[aria-pressed="true"]')).toContain("var(--accent-text");
    expect(rule(".cruise-instruments .phone-dash-gear")).toContain("var(--accent-line");
    expect(rule(".cruise-menu :focus-visible")).toContain("var(--menu-accent-line)");
    expect(rule('.cruise-menu .segmented button[aria-pressed="true"]')).toContain("color: var(--menu-accent-text)");
    expect(rule('.journey-milestones [data-earned="true"]')).toContain("var(--accent-text");
  });
});
