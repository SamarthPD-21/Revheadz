import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
const root = css.match(/:root\s*\{([\s\S]*?)\n\}/)?.[1] ?? "";

function token(name: string): string | undefined {
  return root.match(new RegExp(`--${name}:\\s*([^;]+);`))?.[1].trim();
}

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
}

describe("interface tokens", () => {
  it("keeps the existing public variables", () => {
    expect(token("background")).toBe("#0b0b0f");
    expect(token("foreground")).toBe("#f5f5f6");
    expect(token("text-secondary")).toBe("#aaaab4");
    expect(token("focus-ring")).toBe("#fdba74");
  });

  it("defines semantic colour tokens", () => {
    for (const name of ["surface", "surface-elevated", "border", "border-strong", "action", "success", "warning", "critical"]) {
      expect(token(name), name).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it("defines the 4 to 64 spacing scale", () => {
    const steps = [4, 8, 12, 16, 24, 32, 48, 64];
    for (const px of steps) expect(token(`space-${px}`)).toBe(`${px}px`);
  });

  it("defines control, panel and floating radii", () => {
    expect(token("radius-control")).toBe("8px");
    expect(token("radius-panel")).toBe("12px");
    expect(token("radius-float")).toBe("1.25rem");
  });

  it("is consumed by shared controls and surfaces", () => {
    expect(rule(".chip")).toContain("var(--border)");
    expect(rule(".btn-quiet")).toContain("var(--border)");
    expect(rule(".notice")).toContain("var(--radius-control)");
    expect(rule(".notice")).toContain("var(--warning)");
    expect(rule(".menu-section")).toContain("var(--radius-float)");
    expect(rule(".menu-section")).toContain("var(--border-subtle)");
    expect(rule(".cruise-quick-actions")).toContain("var(--radius-float)");
    expect(rule(".hero-rev-btn")).toContain("var(--action)");
    expect(rule(".cruise-controller-note")).toContain("var(--radius-panel)");
    expect(rule(".menu-option-primary b")).toContain("var(--action)");
    expect(rule(".cruise-quick-actions > * + *")).toContain("var(--border-subtle)");
    expect(rule(".menu-heading")).toContain("var(--space-16)");
    expect(rule(".menu-tiles")).toContain("var(--space-8)");
  });

  it("only references tokens that exist", () => {
    const names = ["surface", "surface-elevated", "border", "border-strong", "border-subtle", "action", "success", "warning", "warning-border", "warning-surface", "critical", "radius-control", "radius-panel", "radius-float", "space-8", "space-16"];
    for (const name of names) expect(token(name), name).toBeTruthy();
    const used = new Set([...css.matchAll(/var\(--((?:space|radius|border|surface|warning|critical|success|action)[a-z0-9-]*)\)/g)].map((m) => m[1]));
    for (const name of used) expect(token(name), name).toBeTruthy();
  });
});
