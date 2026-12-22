"use client";

import { useEffect, useRef } from "react";
import type { IgnitionState, SimState } from "../../lib/sim/types";
import { gearLabel, speedLabel } from "../gaugeDraw";
import { instrumentSweep, revBarFlash } from "../../lib/cruise/instruments";
import { useFrame } from "../useFrame";
import styles from "./IgnitionFeedback.module.css";

/** How long the rev bar takes to ease from the end of the sweep onto the real revs. */
export const DASH_SETTLE_MS = 450;

type RevInput = Pick<SimState, "ignition" | "startProgress" | "rpm">;

/**
 * Where the rev bar should sit, 0 to 1. While cranking it follows the instrument sweep from
 * startProgress (held at rest when motion is reduced); otherwise it shows the real revs.
 */
export function dashRevTarget(state: RevInput, redlineRpm: number, reducedMotion: boolean): number {
  if (state.ignition === "cranking") return reducedMotion ? 0 : instrumentSweep(state as SimState);
  return Math.max(0, Math.min(1, state.rpm / redlineRpm));
}

/** One frame of easing toward the target; fast enough to land well inside DASH_SETTLE_MS. */
export function settleRev(shown: number, target: number, dtSeconds: number): number {
  const k = 1 - Math.exp(-Math.max(0, dtSeconds) * 14);
  return shown + (target - shown) * k;
}

/** The road stays clear: speed, gear and a thin rev bar in one cluster. */
export function PhoneDash({ state, redlineRpm, accent }: { state: SimState; redlineRpm: number; accent: string }) {
  const root = useRef<HTMLDivElement>(null);
  const speed = useRef<HTMLElement>(null);
  const gear = useRef<HTMLElement>(null);
  const revs = useRef<HTMLSpanElement>(null);
  const last = useRef({ kmh: -1, gear: "", rev: -1, flash: false, ignition: "off" as IgnitionState, shown: 0, settleUntil: 0, at: 0 });
  const reducedMotion = useRef(false);

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => {
      reducedMotion.current = query.matches;
    };
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  useFrame((now) => {
    const was = last.current;
    const reduced = reducedMotion.current;
    const dt = was.at ? (now - was.at) / 1000 : 0;
    was.at = now;
    if (state.ignition !== was.ignition) {
      // the sweep hands over to the real revs with a short ease, never a jump
      was.settleUntil = state.ignition === "running" && was.ignition === "cranking" && !reduced ? now + DASH_SETTLE_MS : 0;
      was.ignition = state.ignition;
      if (root.current) root.current.dataset.ignition = state.ignition;
    }
    const kmh = speedLabel(state.speedKmh);
    const g = gearLabel(state.gear);
    const target = dashRevTarget(state, redlineRpm, reduced);
    was.shown = now < was.settleUntil ? settleRev(was.shown, target, dt) : target;
    const rev = Math.round(was.shown * 100);
    const flash = revBarFlash(state.rpm, redlineRpm, state.limiterActive, now / 1000);
    if (flash !== was.flash && revs.current) revs.current.style.opacity = flash ? "0.35" : "1";
    was.flash = flash;
    if (kmh !== was.kmh && speed.current) speed.current.textContent = String(kmh);
    if (g !== was.gear && gear.current) gear.current.textContent = g;
    if (rev !== was.rev && revs.current) {
      revs.current.style.transform = `scaleX(${rev / 100})`;
      revs.current.dataset.red = rev >= 92 ? "1" : "0";
    }
    was.kmh = kmh;
    was.gear = g;
    was.rev = rev;
  });
  return (
    <div ref={root} className={`phone-dash ${styles.dash}`} data-ignition="off" style={{ "--accent": accent } as React.CSSProperties} role="group" aria-label="Driving instruments">
      <b ref={gear} className="phone-dash-gear" aria-label="Gear">
        N
      </b>
      <div className="phone-dash-speed">
        <b ref={speed} aria-label="Speed in kilometres per hour">0</b>
        <small>km/h</small>
      </div>
      <span className="phone-dash-revs">
        <span ref={revs} />
      </span>
    </div>
  );
}
