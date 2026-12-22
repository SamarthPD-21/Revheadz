import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { IgnitionButtonView, ignitionCopy, ignitionPressed, nextIgnitionPhase, type IgnitionPhase } from "../components/IgnitionButton";
import { DASH_SETTLE_MS, dashRevTarget, settleRev } from "../components/cruise/PhoneDash";
import { instrumentSweep } from "../lib/cruise/instruments";
import { roadModel } from "../lib/cruise/specs";
import { Simulation, STEP } from "../lib/sim/Simulation";
import type { SimState } from "../lib/sim/types";
import { vehicles } from "../lib/vehicles";

const PHASES: IgnitionPhase[] = ["off", "pending", "cranking", "running", "interrupted"];
const noop = () => {};

function car() {
  const vehicle = vehicles.find((v) => v.type !== "bike") ?? vehicles[0];
  const sim = new Simulation(vehicle);
  sim.model = roadModel(vehicle);
  return { sim, redline: vehicle.engine.redlineRpm };
}

describe("ignition phases", () => {
  it("runs off, pending, cranking, running in order", () => {
    let phase: IgnitionPhase = "off";
    phase = nextIgnitionPhase(phase, "off", true);
    expect(phase).toBe("pending");
    phase = nextIgnitionPhase(phase, "cranking", false);
    expect(phase).toBe("cranking");
    phase = nextIgnitionPhase(phase, "running", false);
    expect(phase).toBe("running");
  });

  it("marks a start cut short while cranking as interrupted, until the next press", () => {
    let phase = nextIgnitionPhase("cranking", "off", false);
    expect(phase).toBe("interrupted");
    phase = nextIgnitionPhase(phase, "off", false);
    expect(phase).toBe("interrupted");
    phase = nextIgnitionPhase(phase, "off", true);
    expect(phase).toBe("pending");
    expect(nextIgnitionPhase(phase, "cranking", false)).toBe("cranking");
  });

  it("goes back to plain off after a stall or a normal stop", () => {
    expect(nextIgnitionPhase("running", "off", false)).toBe("off");
    expect(nextIgnitionPhase("off", "off", false)).toBe("off");
  });

  it("follows the real sim through a stopped crank and a restart, catching on the same step", () => {
    const { sim } = car();
    let phase: IgnitionPhase = "off";
    const follow = (pending = false) => (phase = nextIgnitionPhase(phase, sim.state.ignition, pending));

    follow(true);
    expect(phase).toBe("pending");
    sim.toggleIgnition();
    follow();
    expect(phase).toBe("cranking");
    for (let i = 0; i < 5; i++) sim.step(STEP);
    expect(sim.state.startProgress).toBeGreaterThan(0);
    sim.toggleIgnition();
    follow();
    expect(phase).toBe("interrupted");
    expect(sim.state.startProgress).toBe(0);

    follow(true);
    sim.toggleIgnition();
    follow();
    expect(phase).toBe("cranking");
    expect(sim.state.startProgress).toBe(0);
    let steps = 0;
    while (sim.state.ignition === "cranking" && steps < 600) {
      sim.step(STEP);
      steps++;
      follow();
      expect(phase).toBe(sim.state.ignition);
    }
    expect(phase).toBe("running");
  }, 60_000);
});

describe("ignition button markup", () => {
  const render = (phase: IgnitionPhase, compact: boolean, disabled = false) =>
    renderToStaticMarkup(createElement(IgnitionButtonView, { phase, compact, disabled, onPress: noop }));

  it.each(PHASES)("exposes the %s phase on both buttons", (phase) => {
    for (const compact of [false, true]) {
      const html = render(phase, compact);
      expect(html).toContain(`data-phase="${phase}"`);
      expect(html).toContain(`aria-label="${ignitionCopy(phase).label} (I)"`);
      expect(html).toContain(`aria-pressed="${String(ignitionPressed(phase))}"`);
      const busy = phase === "pending" || phase === "cranking";
      expect(html.includes('aria-busy="true"')).toBe(busy);
    }
  });

  it("states the pressed state accurately", () => {
    expect(ignitionPressed("running")).toBe(true);
    expect(ignitionPressed("cranking")).toBe("mixed");
    for (const p of ["off", "pending", "interrupted"] as const) expect(ignitionPressed(p)).toBe(false);
  });

  it("keeps the big button's visible text out of the accessible name and shows the phase", () => {
    expect(render("cranking", false)).toContain(">Cranking<");
    expect(render("interrupted", false)).toContain(">Interrupted<");
    expect(render("running", false)).toContain(">Stop<");
    expect(render("off", false)).toMatch(/<span[^>]*aria-hidden="true"[^>]*><span[^>]*>Engine/);
  });

  it("only breathes when it is waiting for a press", () => {
    expect(render("off", false)).toContain("ignition-idle");
    expect(render("interrupted", false)).toContain("ignition-idle");
    expect(render("off", false, true)).not.toContain("ignition-idle");
    for (const p of ["pending", "cranking", "running"] as const) expect(render(p, false)).not.toContain("ignition-idle");
  });

  it("marks the compact button's state for the toolbar styles", () => {
    expect(render("running", true)).toContain('data-on="1"');
    expect(render("cranking", true)).toContain('data-on="busy"');
    expect(render("pending", true)).toContain('data-on="busy"');
    expect(render("off", true)).toContain('data-on="0"');
  });

  it("turns off its animations when motion is reduced", () => {
    const css = readFileSync(path.join(process.cwd(), "components/cruise/IgnitionFeedback.module.css"), "utf8");
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toContain("animation: none");
    expect(reduced).toContain("transition: none");
  });
});

describe("dash sweep", () => {
  const at = (ignition: SimState["ignition"], startProgress: number, rpm = 0) => ({ ignition, startProgress, rpm });

  it("starts and ends the crank sweep at rest and peaks at 45%", () => {
    expect(dashRevTarget(at("cranking", 0), 7000, false)).toBe(0);
    expect(dashRevTarget(at("cranking", 0.45), 7000, false)).toBeCloseTo(1, 6);
    expect(dashRevTarget(at("cranking", 1), 7000, false)).toBeCloseTo(0, 6);
  });

  it("clamps startProgress outside 0 to 1", () => {
    expect(dashRevTarget(at("cranking", -0.5), 7000, false)).toBe(0);
    expect(dashRevTarget(at("cranking", 1.5), 7000, false)).toBeCloseTo(0, 6);
  });

  it("matches the shared instrument sweep throughout the crank", () => {
    for (let p = 0; p <= 1; p += 0.05) {
      const state = at("cranking", p) as SimState;
      expect(dashRevTarget(state, 7000, false)).toBe(instrumentSweep(state));
    }
  });

  it("holds the bar still while cranking when motion is reduced", () => {
    expect(dashRevTarget(at("cranking", 0.45), 7000, true)).toBe(0);
  });

  it("shows the real revs once running, clamped to the bar", () => {
    expect(dashRevTarget(at("running", 1, 3500), 7000, false)).toBeCloseTo(0.5);
    expect(dashRevTarget(at("running", 1, 9000), 7000, false)).toBe(1);
    expect(dashRevTarget(at("off", 0, 0), 7000, false)).toBe(0);
  });

  it("settles from the end of the sweep onto idle inside the settle window", () => {
    const target = 0.15;
    let shown = 0;
    const frame = 1 / 60;
    for (let t = 0; t < DASH_SETTLE_MS / 1000; t += frame) {
      const next = settleRev(shown, target, frame);
      expect(next).toBeGreaterThanOrEqual(shown);
      expect(next).toBeLessThanOrEqual(target);
      shown = next;
    }
    expect(Math.round(shown * 100)).toBe(Math.round(target * 100));
    expect(settleRev(0.3, 0.3, frame)).toBe(0.3);
    expect(settleRev(0.2, 0.5, 0)).toBe(0.2);
  });

  it("the real sim lands on idle revs when the engine catches", () => {
    const { sim, redline } = car();
    sim.toggleIgnition();
    let peak = 0;
    while (sim.state.ignition === "cranking") {
      peak = Math.max(peak, dashRevTarget(sim.state, redline, false));
      sim.step(STEP);
    }
    expect(peak).toBeGreaterThan(0.95);
    const running = dashRevTarget(sim.state, redline, false);
    expect(running).toBeGreaterThan(0);
    expect(running).toBeLessThan(0.5);
  }, 60_000);
});
