"use client";

import { useEffect, useRef, useState } from "react";
import { useEngineState } from "../hooks/useEngineState";
import type { IgnitionState, SimListener, SimState } from "../lib/sim/types";
import { flash, useFrame } from "./useFrame";
import { pressHandlers } from "./press";
import type { LowFreqStore } from "../lib/sim/LowFreqStore";
import styles from "./cruise/IgnitionFeedback.module.css";

/** What the driver sees: the sim's ignition plus the wait for sound and a start that was cut short. */
export type IgnitionPhase = "off" | "pending" | "cranking" | "running" | "interrupted";

/**
 * The next visual phase. A start that goes from cranking back to off was interrupted, and it
 * stays that way until the next press or a fresh start; everything else follows the sim.
 */
export function nextIgnitionPhase(prev: IgnitionPhase, ignition: IgnitionState, pending: boolean): IgnitionPhase {
  if (ignition === "running") return "running";
  if (ignition === "cranking") return "cranking";
  if (pending) return "pending";
  if (prev === "cranking" || prev === "interrupted") return "interrupted";
  return "off";
}

interface PhaseCopy {
  /** Accessible name, without the key hint. */
  label: string;
  /** Small line on the big button. */
  caption: string;
  /** Large line on the big button. */
  action: string;
}

const COPY: Record<IgnitionPhase, PhaseCopy> = {
  off: { label: "Start engine", caption: "Engine", action: "Start" },
  pending: { label: "Starting engine, waiting for sound", caption: "Engine", action: "Ready" },
  cranking: { label: "Engine cranking, press to stop", caption: "Engine", action: "Cranking" },
  running: { label: "Stop engine", caption: "Engine", action: "Stop" },
  interrupted: { label: "Start interrupted, start engine again", caption: "Interrupted", action: "Start" },
};

export function ignitionCopy(phase: IgnitionPhase): PhaseCopy {
  return COPY[phase];
}

/** aria-pressed for the toggle: on when running, mixed while it cranks, off otherwise. */
export function ignitionPressed(phase: IgnitionPhase): boolean | "mixed" {
  return phase === "running" ? true : phase === "cranking" ? "mixed" : false;
}

interface ViewProps {
  phase: IgnitionPhase;
  disabled?: boolean;
  compact?: boolean;
  onPress: () => void;
  buttonRef?: React.Ref<HTMLButtonElement>;
}

/** The markup for each phase, kept apart from the sim so every state can be rendered on its own. */
export function IgnitionButtonView({ phase, disabled = false, compact = false, onPress, buttonRef }: ViewProps) {
  const copy = COPY[phase];
  const running = phase === "running";
  const busy = phase === "pending" || phase === "cranking";
  const label = `${copy.label} (I)`;
  const shared = {
    ref: buttonRef,
    type: "button" as const,
    disabled,
    ...pressHandlers(onPress),
    "aria-label": label,
    "aria-pressed": ignitionPressed(phase),
    "aria-busy": busy || undefined,
    "data-phase": phase,
  };
  if (compact) {
    return (
      <button
        {...shared}
        title={label}
        data-on={running ? "1" : busy ? "busy" : "0"}
        className={`ignition ignition-mini ${styles.button} ${styles.mini} grid h-9 w-9 shrink-0 touch-none select-none place-items-center rounded-full border transition active:scale-90`}
      >
        <svg viewBox="0 0 20 20" className="h-4 w-4" aria-hidden>
          <path d="M10 2.5v6.5M6 5.2a6 6 0 108 0" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
        </svg>
      </button>
    );
  }
  const idle = (phase === "off" || phase === "interrupted") && !disabled;
  return (
    <button
      {...shared}
      className={`ignition ${idle ? "ignition-idle" : ""} ${styles.button} ${styles.main} group relative grid aspect-square shrink-0 touch-none select-none place-items-center rounded-full border-4 outline-offset-4 transition ${
        running
          ? "border-red-500/70 bg-gradient-to-b from-red-500 to-red-700 shadow-[0_0_30px_-4px_rgba(239,68,68,0.8)]"
          : "border-zinc-600 bg-gradient-to-b from-zinc-700 to-zinc-900 shadow-[0_0_24px_-8px_rgba(249,115,22,0.6)] hover:border-orange-400/70"
      } active:scale-95`}
    >
      <span className={styles.ring} aria-hidden />
      <span className="relative flex flex-col items-center leading-none" aria-hidden>
        <span className={`text-[11px] font-medium ${running ? "text-red-100" : phase === "interrupted" ? "text-amber-200" : "text-zinc-400"}`}>{copy.caption}</span>
        <span className={`mt-0.5 font-black ${phase === "cranking" ? "text-xs" : "text-base"} ${running ? "text-white" : busy ? "text-orange-200" : "text-orange-400"}`}>
          {copy.action}
        </span>
      </span>
    </button>
  );
}

interface Props {
  store: LowFreqStore;
  /** Must run synchronously in the tap handler: it creates/resumes the AudioContext. */
  onPress: () => void;
  pending: boolean;
  disabled?: boolean;
  /** Simulation events, so the button reacts to the I key as well as taps. */
  subscribe: (fn: SimListener) => () => void;
  /** A small power button for the toolbar instead of the big push-button. */
  compact?: boolean;
  /** Live sim state; when given, the ring follows startProgress while the engine cranks. */
  state?: SimState;
}

/** Push-button start, like a modern car. */
export function IgnitionButton({ store, onPress, pending, disabled = false, subscribe, compact = false, state }: Props) {
  const { ignition } = useEngineState(store);
  const ref = useRef<HTMLButtonElement>(null);
  const [phase, setPhase] = useState<IgnitionPhase>(() => nextIgnitionPhase("off", ignition, pending));
  const next = nextIgnitionPhase(phase, ignition, pending);
  if (next !== phase) setPhase(next);
  const shownProgress = useRef(-1);

  useEffect(() => subscribe((e) => (e.type === "start" || e.type === "stop") && flash(ref.current, 200)), [subscribe]);
  // Keyboard and controller presses land here too, so every input gets the same instant feedback.
  const lastPhase = useRef<IgnitionPhase>(phase);
  useEffect(() => {
    const el = ref.current;
    const from = lastPhase.current;
    lastPhase.current = phase;
    if (!el || from === phase) return;
    if (phase === "pending") flash(el, 200);
    // The moment the engine catches, the emphasis moves straight to this button.
    if (phase === "running" && from === "cranking") {
      el.dataset.caught = "1";
      const timer = window.setTimeout(() => delete el.dataset.caught, 700);
      return () => {
        window.clearTimeout(timer);
        delete el.dataset.caught;
      };
    }
  }, [phase]);
  useFrame(() => {
    const el = ref.current;
    if (!el || !state) return;
    const p = state.ignition === "cranking" ? Math.round(Math.max(0, Math.min(1, state.startProgress ?? 0)) * 100) : 0;
    if (p === shownProgress.current) return;
    shownProgress.current = p;
    el.style.setProperty("--ignition-progress", String(p / 100));
  });

  const press = () => {
    // Shown on the same frame as the tap, before the sound is ready or the sim reacts.
    flash(ref.current, 200);
    onPress();
  };
  return <IgnitionButtonView phase={phase} disabled={disabled} compact={compact} onPress={press} buttonRef={ref} />;
}
