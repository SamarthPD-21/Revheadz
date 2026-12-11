"use client";

import { useRef } from "react";
import type { SimState } from "../../lib/sim/types";
import { gearLabel, speedLabel } from "../gaugeDraw";
import { instrumentSweep, revBarFlash } from "../../lib/cruise/instruments";
import { useFrame } from "../useFrame";

/** The road stays clear: speed, gear and a thin rev bar in one cluster. */
export function PhoneDash({ state, redlineRpm, accent }: { state: SimState; redlineRpm: number; accent: string }) {
  const speed = useRef<HTMLElement>(null);
  const gear = useRef<HTMLElement>(null);
  const revs = useRef<HTMLSpanElement>(null);
  const last = useRef({ kmh: -1, gear: "", rev: -1, flash: false });

  useFrame((now) => {
    const kmh = speedLabel(state.speedKmh);
    const g = gearLabel(state.gear);
    const rev = Math.round((state.ignition === "cranking" ? instrumentSweep(state) : Math.min(1, state.rpm / redlineRpm)) * 100);
    const flash = revBarFlash(state.rpm, redlineRpm, state.limiterActive, now / 1000);
    const was = last.current;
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
    <div className="phone-dash" style={{ "--accent": accent } as React.CSSProperties} role="group" aria-label="Driving instruments">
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
