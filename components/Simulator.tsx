"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useEngineState } from "../hooks/useEngineState";
import { trackEvent } from "../lib/analytics";
import { AudioEngine } from "../lib/audio/AudioEngine";
import { InputManager } from "../lib/input/InputManager";
import { Simulation } from "../lib/sim/Simulation";
import type { SimListener } from "../lib/sim/types";
import type { VehicleConfig } from "../lib/vehicles/types";
import { BrakePad } from "./BrakePad";
import { IgnitionButton } from "./IgnitionButton";
import { ShiftButtons } from "./ShiftButtons";
import { ThrottleControl } from "./ThrottleControl";
import { TrackView } from "./TrackView";
import { blockTouchMenu, pressHandlers } from "./press";
import { KeyLegend } from "./KeyLegend";
import { LogoMark } from "./Logo";
import { flash } from "./useFrame";
import { VehiclePicker, type PickerVehicle } from "./VehiclePicker";
import { DriveMore } from "./DriveMore";
import { useGestureResume } from "./useGestureResume";
import { accentPalette, accentVars } from "../lib/ui/accentContrast";
import { markDriven } from "../lib/garageStore";
import { loadTrackTime, saveTrackTime, type TimeOfDay } from "../lib/ui/trackTime";

export type SoundSet = "recorded" | "generated";

interface Rig {
  sim: Simulation;
  input: InputManager;
  /** The live audio engine; replaced when the sound set is switched. */
  audio: { current: AudioEngine };
  press: () => void;
  shiftUp: () => void;
  shiftDown: () => void;
  neutral: () => void;
  subscribe: (fn: SimListener) => () => void;
  gear: () => number;
  /** Switches between real-recording and engine-model sound. Call from a tap (it may unlock audio). */
  setSound: (set: SoundSet) => void;
  setVolume: (v: number) => void;
  /** Reports the current (and every future) engine's load status; returns an unsubscribe. */
  bindStatus: (fn: (s: LoadState) => void) => () => void;
}

type LoadState = "idle" | "loading" | "ready" | "error";

/** Builds the (side-effect free) objects for one vehicle; wiring happens in the effect. */
function createRig(vehicle: VehicleConfig, onFirstPress: () => void, onPending: (p: boolean) => void): Rig {
  const sim = new Simulation(vehicle);
  const audio = { current: new AudioEngine(vehicle) };
  let volume = 0.8;
  let onStatus: (s: LoadState) => void = () => undefined;
  let offStatus = () => {};
  let starting = false;

  const press = () => {
    const engine = audio.current;
    engine.unlock(); // must happen synchronously inside the tap/key handler
    if (sim.state.ignition !== "off") {
      sim.toggleIgnition();
      return;
    }
    if (starting) return;
    trackEvent("ignition_pressed", { vehicle: vehicle.id });
    onFirstPress();
    starting = true;
    onPending(true);
    // Give the recordings a moment to decode so the first start-up isn't silent.
    void engine.whenReady(2500).then(() => {
      starting = false;
      onPending(false);
      if (sim.state.ignition === "off") sim.toggleIgnition();
    });
  };

  const setSound = (set: SoundSet) => {
    const prevEngine = audio.current;
    const next = new AudioEngine(vehicle, set === "generated" && vehicle.audioGenerated ? vehicle.audioGenerated : vehicle.audio);
    next.attach();
    next.setVolume(volume);
    offStatus();
    offStatus = next.onStatus(onStatus);
    if (prevEngine.unlocked) next.unlock(); // still inside the tap: keep sound going
    prevEngine.dispose();
    audio.current = next;
    trackEvent("sound_set", { vehicle: vehicle.id, set });
  };

  const input = new InputManager({
    ignition: press,
    shiftUp: () => sim.shiftUp(),
    shiftDown: () => sim.shiftDown(),
    neutral: () => sim.neutral(),
  }, { space: "blip" });
  const setVolume = (v: number) => {
    volume = v;
    audio.current.setVolume(v);
  };
  const bindStatus = (fn: (s: LoadState) => void) => {
    onStatus = fn;
    offStatus = audio.current.onStatus(fn);
    return () => {
      offStatus();
      onStatus = () => undefined;
    };
  };
  return {
    sim,
    audio,
    input,
    press,
    setSound,
    setVolume,
    bindStatus,
    shiftUp: () => sim.shiftUp(),
    shiftDown: () => sim.shiftDown(),
    neutral: () => sim.neutral(),
    subscribe: (fn: SimListener) => sim.subscribe(fn),
    gear: () => sim.state.gear,
  };
}

export interface Neighbour {
  id: string;
  name: string;
}

interface Props {
  vehicle: VehicleConfig;
  prev: Neighbour;
  next: Neighbour;
  maxKmh: number;
  garage: PickerVehicle[];
}

/** Owns the simulation loop, input and audio for one vehicle. Client-only. */
export default function Simulator({ vehicle, prev, next, maxKmh, garage }: Props) {
  const [volume, setVolume] = useState(0.8);
  const [loadState, setLoadState] = useState<LoadState>("idle");
  const [everStarted, setEverStarted] = useState(false);
  const [pending, setPending] = useState(false);
  const [soundSet, setSoundSet] = useState<SoundSet>("recorded");
  const [muted, setMuted] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  // client-only component: the remembered time of day can be read straight away
  const [timeOfDay, setTimeOfDay] = useState<TimeOfDay>(() => loadTrackTime());
  const volumeRef = useRef(0.8);
  const mainRef = useRef<HTMLElement>(null);
  const router = useRouter();
  const [rig] = useState(() => createRig(vehicle, () => setEverStarted(true), setPending));

  const applyVolume = (v: number, mute: boolean) => {
    volumeRef.current = v;
    rig.setVolume(mute ? 0 : v);
  };
  const toggleMute = () => {
    setMuted(!muted);
    applyVolume(volumeRef.current, !muted);
  };
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen?.();
    else void document.documentElement.requestFullscreen?.().catch(() => undefined);
  };

  // App-level shortcuts (driving keys live in InputManager): M mute, F fullscreen, [ ] change vehicle.
  const shortcuts = useRef({ toggleMute, toggleFullscreen, go: (id: string) => router.push(`/drive/${id}`) });
  useEffect(() => {
    shortcuts.current = { toggleMute, toggleFullscreen, go: (id: string) => router.push(`/drive/${id}`) };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target instanceof HTMLInputElement) return;
      const s = shortcuts.current;
      if (e.code === "KeyM") s.toggleMute();
      else if (e.code === "KeyF") s.toggleFullscreen();
      else if (e.code === "BracketLeft") s.go(prev.id);
      else if (e.code === "BracketRight") s.go(next.id);
    };
    const onFs = () => setFullscreen(Boolean(document.fullscreenElement));
    window.addEventListener("keydown", onKey);
    document.addEventListener("fullscreenchange", onFs);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("fullscreenchange", onFs);
    };
  }, [prev.id, next.id]);

  useEffect(() => markDriven(vehicle.id), [vehicle.id]);

  useEffect(() => {
    const { sim, audio, input } = rig;
    audio.current.attach();
    rig.setVolume(volumeRef.current);
    input.attach();

    let lastBuzz = 0;
    const offSim = sim.subscribe((e) => {
      audio.current.handleEvent(e);
      if (e.type === "shift") navigator.vibrate?.(12);
      if (e.type === "limiter") {
        // red vignette pulse (and a tiny buzz on phones) each time the limiter cuts in
        flash(mainRef.current, 110);
        const now = performance.now();
        if (now - lastBuzz > 180) {
          lastBuzz = now;
          navigator.vibrate?.(6);
        }
      }
    });
    const unbindStatus = rig.bindStatus(setLoadState);

    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      input.apply(sim.input, now);
      sim.advance((now - last) / 1000);
      last = now;
      audio.current.update(sim.state);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);

    const startedAt = performance.now();
    // Leaving the page must fully stop the sound.
    return () => {
      cancelAnimationFrame(raf);
      input.detach();
      offSim();
      unbindStatus();
      audio.current.dispose();
      trackEvent("drive_seconds", { vehicle: vehicle.id, seconds: Math.round((performance.now() - startedAt) / 1000) });
    };
  }, [rig, vehicle.id]);

  useGestureResume(() => {
    if (rig.audio.current.unlocked) rig.audio.current.unlock();
  });
  const { sim, input, press, setSound } = rig;
  const { ignition } = useEngineState(sim.store);
  const canSwitch = Boolean(vehicle.ui.recorded && vehicle.audioGenerated);
  // client-only component, so document is available; iOS Safari has no element fullscreen
  const canFullscreen = Boolean(document.fullscreenEnabled);

  const accent = vehicle.ui.accent;
  const accentLine = accentPalette(accent, "drive").line;
  const navLink =
    "hidden h-9 w-9 shrink-0 place-items-center rounded-full text-zinc-400 transition hover:bg-white/10 hover:text-white active:scale-90 sm:grid";
  const iconBtn =
    "grid h-9 w-9 shrink-0 place-items-center rounded-full border border-white/10 bg-white/5 text-zinc-300 transition hover:border-white/25 hover:text-white active:scale-90";

  return (
    <main ref={mainRef} className="drive" onContextMenu={blockTouchMenu} style={accentVars(accent, "drive") as React.CSSProperties}>
      {/* the strip fills the screen; everything else floats over it */}
      <section className="drive-stage" aria-label="Drag strip">
        <TrackView sim={sim} vehicle={vehicle} subscribe={rig.subscribe} maxKmh={maxKmh} timeOfDay={timeOfDay} />
      </section>
      <div className="limiter-vignette pointer-events-none fixed inset-0 z-50" />
      <header className="drive-header flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1 sm:gap-2">
          <Link href="/playground" className="group mr-1 flex shrink-0 items-center gap-2 rounded-xl p-0.5 transition active:scale-95" aria-label="Back to the playground" title="Playground">
            <LogoMark className="h-9 w-9 transition group-hover:brightness-125" />
          </Link>
          <Link href={`/drive/${prev.id}`} className={`${navLink} phone-hide`} aria-label={`Previous vehicle: ${prev.name}`} title={`${prev.name} ( [ )`}>
            <Chevron dir="left" />
          </Link>
          <VehiclePicker
            current={{ id: vehicle.id, name: vehicle.name, make: vehicle.ui.make, year: vehicle.ui.year, layout: vehicle.ui.layout, accent }}
            vehicles={garage}
            eyebrow={[[vehicle.ui.year, vehicle.ui.make ?? vehicle.ui.category].filter(Boolean).join(" "), vehicle.ui.layout].filter(Boolean)}
          />
          <Link href={`/drive/${next.id}`} className={`${navLink} phone-hide`} aria-label={`Next vehicle: ${next.name}`} title={`${next.name} ( ] )`}>
            <Chevron dir="right" />
          </Link>
        </div>
        <div className="flex items-center gap-1.5 sm:gap-2">
          <IgnitionButton store={sim.store} onPress={press} pending={pending} subscribe={rig.subscribe} compact />
          <DriveMore>
          <Link href={`/cruise/${vehicle.id}`} className="chip shrink-0 hide-narrow" title={`Take the ${vehicle.name} for a cruise`}>
            <span className="drive-more-hide">Cruise</span>
            <span className="drive-more-label">Take it for a cruise</span>
          </Link>
          <button
            type="button"
            className={`${iconBtn} hide-narrow`}
            onClick={() => {
              const next = timeOfDay === "night" ? "dusk" : "night";
              setTimeOfDay(next);
              saveTrackTime(next);
            }}
            aria-label={timeOfDay === "night" ? "Switch the strip to dusk" : "Switch the strip to night"}
            title={timeOfDay === "night" ? "Dusk" : "Night"}
          >
            <TimeIcon time={timeOfDay} />
            <span className="drive-more-label">{timeOfDay === "night" ? "Switch the strip to dusk" : "Switch the strip to night"}</span>
          </button>
          {canSwitch && <span className="drive-more-label drive-more-caption" aria-hidden>Engine sound</span>}
          {canSwitch && (
            <div className="segmented" role="group" aria-label="Sound source" data-keep-open>
              {(["recorded", "generated"] as const).map((set) => (
                <button
                  key={set}
                  type="button"
                  aria-pressed={soundSet === set}
                  title={set === "recorded" ? "Real engine recording" : "Sound synthesised from the engine model"}
                  {...pressHandlers(() => {
                    if (soundSet === set) return;
                    setSound(set);
                    setSoundSet(set);
                  })}
                >
                  {set === "recorded" ? "Real" : "Model"}
                </button>
              ))}
            </div>
          )}
          <div className="volume flex items-center gap-1 rounded-full border border-white/10 bg-white/5 p-0.5 sm:pr-3">
            <button type="button" className="grid h-8 w-8 place-items-center rounded-full text-zinc-300 transition hover:text-white active:scale-90" onClick={toggleMute} aria-pressed={muted} aria-label={muted ? "Unmute (M)" : "Mute (M)"} title={muted ? "Unmute (M)" : "Mute (M)"}>
              <SpeakerIcon muted={muted || volume === 0} />
              <span className="drive-more-label">{muted ? "Unmute" : "Mute"}</span>
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={muted ? 0 : volume}
              aria-label="Master volume"
              className="hidden w-28 sm:block"
              style={{ accentColor: accentLine }}
              onChange={(e) => {
                const v = Number(e.target.value);
                setVolume(v);
                setMuted(false);
                applyVolume(v, false);
              }}
            />
          </div>
          {canFullscreen && (
          <button type="button" className={`drive-fs ${iconBtn}`} onClick={toggleFullscreen} aria-pressed={fullscreen} aria-label="Fullscreen (F)" title="Fullscreen (F)">
            <FullscreenIcon exit={fullscreen} />
            <span className="drive-more-label">Fullscreen</span>
          </button>
          )}
          </DriveMore>
        </div>
      </header>

      {ignition === "off" && (
        <div className="drive-start">
          {!everStarted && (
            <p className="drive-start-warning rounded-lg border border-yellow-500/20 bg-yellow-500/10 px-3 py-1.5 text-[11px] text-yellow-200" role="note">
              Turn your volume down first. Engines are loud.
            </p>
          )}
          <IgnitionButton store={sim.store} onPress={press} pending={pending} subscribe={rig.subscribe} />
        </div>
      )}
      <p className="drive-status" aria-live="polite">
        {loadState === "loading" ? "Loading sounds…" : loadState === "error" ? "Using synthesized sound" : ""}
      </p>

      {/* touch: shifts and brake under the left thumb, gas under the right */}
      <div className="drive-touch">
        <div className="drive-touch-left">
          <ShiftButtons onUp={rig.shiftUp} onDown={rig.shiftDown} onNeutral={rig.neutral} subscribe={rig.subscribe} gear={rig.gear} />
          <div className="drive-touch-brake">
            <BrakePad input={input} />
          </div>
        </div>
        <div className="drive-touch-gas">
          <ThrottleControl input={input} accent={accent} />
        </div>
      </div>
      <KeyLegend input={input} />
    </main>
  );
}

function Chevron({ dir }: { dir: "left" | "right" }) {
  return (
    <svg viewBox="0 0 16 16" className="h-4 w-4" aria-hidden>
      <path d={dir === "left" ? "M10 3L5 8l5 5" : "M6 3l5 5-5 5"} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** What the strip looks like now: a moon at night, a sun setting behind the horizon at dusk. */
function TimeIcon({ time }: { time: TimeOfDay }) {
  return (
    <svg viewBox="0 0 20 20" className="h-4 w-4" aria-hidden>
      {time === "night" ? (
        <path d="M15.5 12.5A6.5 6.5 0 017.5 4.5a6.5 6.5 0 108 8z" fill="currentColor" />
      ) : (
        <path d="M5 13a5 5 0 0110 0M2.5 13h15M10 4v2.2M4.3 6.3l1.5 1.5M15.7 6.3l-1.5 1.5" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      )}
    </svg>
  );
}

function SpeakerIcon({ muted }: { muted: boolean }) {
  return (
    <svg viewBox="0 0 20 20" className="h-[18px] w-[18px]" aria-hidden>
      <path d="M3 8v4h3l4 3.5v-11L6 8H3z" fill="currentColor" />
      {muted ? (
        <path d="M13 7.5l5 5m0-5l-5 5" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      ) : (
        <path d="M13 7a4 4 0 010 6m2.2-8.5a7.5 7.5 0 010 11" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      )}
    </svg>
  );
}

function FullscreenIcon({ exit }: { exit: boolean }) {
  return (
    <svg viewBox="0 0 20 20" className="h-4 w-4" aria-hidden>
      <path
        d={exit ? "M8 3v5H3m14 0h-5V3m0 14v-5h5M3 12h5v5" : "M3 8V3h5m4 0h5v5m0 4v5h-5m-4 0H3v-5"}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
