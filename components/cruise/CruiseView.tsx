"use client";
import { toggleHeadlights } from "../../lib/cruise/headlights";

import Link from "next/link";
import { ACCENTS, Flow, advanceJourney, crossedMilestone, loadJourney, migrateJourney, newDrive, recordDrive, saveJourney, totalKm, type Journey } from "../../lib/cruise/journey";
import { JourneyAnnouncements, passLandmarks } from "../../lib/cruise/landmarks";
import { DriveSummary, JourneyPanel } from "./JourneyPanel";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useEngineState } from "../../hooks/useEngineState";
import { trackEvent } from "../../lib/analytics";
import { canRecordCruiseRun, markDriven } from "../../lib/garageStore";
import { AudioEngine } from "../../lib/audio/AudioEngine";
import { HOURS_PER_S } from "../../lib/cruise/hourTransition";
import { BENCH_DT, benchReport, benchRoute, benchSettings } from "../../lib/cruise/benchmark";
import { keepIfSame } from "../../lib/cruise/keepIfSame";
import { SpeedHold, autoShift, safeSpeedKmh } from "../../lib/cruise/autopilot";
import { chassisOf } from "../../lib/cruise/handling";
import { roadModel } from "../../lib/cruise/specs";
import { filterSteering, steeringPressure } from "../../lib/input/steering";
import { createPadState, PAD, readPad } from "../../lib/cruise/gamepad";
import { controllerMenu } from "./controllerMenu";
import { InputManager } from "../../lib/input/InputManager";
import { Simulation } from "../../lib/sim/Simulation";
import type { SimListener } from "../../lib/sim/types";
import type { VehicleConfig } from "../../lib/vehicles/types";
import { BoostGauge } from "../BoostGauge";
import { BrakePad } from "../BrakePad";
import { GasPedal } from "./GasPedal";
import { PhoneDash } from "./PhoneDash";
import { useTiltSteer } from "./tiltSteer";
import { IgnitionButton } from "../IgnitionButton";
import { CruiseLoadFailure, CruiseLoadOverlay } from "../LoadingStage";
import { LogoMark } from "../Logo";
import { ShiftButtons } from "../ShiftButtons";
import { ShiftLights } from "../ShiftLights";
import { Speedometer } from "../Speedometer";
import { Tachometer } from "../Tachometer";
import { VehiclePicker, type PickerVehicle } from "../VehiclePicker";
import { enclosureReverb } from "../../lib/audio/spatial";
import { Ambience, type TyreSound } from "./ambience";
import { FrameGate } from "../../lib/cruise/frameGate";
import { forgetRoad, loadTiles, saveTiles } from "../../lib/cruise/tileCache";
import { hasAuthoredModel, loadCarModel } from "./carGltf";
import { createLoadTracker, createLoadWatch, loadView, pickDifferentSeed, type LoadFailure, type LoadParts, type LoadView } from "./loadProgress";
import { CruiseScene, type Place, type Weather } from "./scene";
import { DriveHintMachine, DriveHintRouter, hintForDriveMode, type HintDevice, type HintGate, type HintId } from "./driveHints";
import { DriveHintControls, DriveHints } from "./DriveHints";
import hintStyles from "./DriveHints.module.css";
import { isPlainEscape, SettingsPanel } from "./SettingsPanel";
import { CAMERA_LABEL, cameraModeOf, nextCameraMode } from "./cameraMode";
import { drawMinimap, minimapScratch } from "./minimap";
import { Odometer, loadOdometer, saveOdometer } from "./Odometer";
import { DEFAULTS, graphicsOf, presetOf, type Settings } from "./settings";
import { NO_STEER, steerHold, type SteerHeld } from "./touchSteer";
import { useGestureResume } from "../useGestureResume";
import { blockTouchMenu } from "../press";
import { accentVars } from "../../lib/ui/accentContrast";
import { RANGES, World, type TileData } from "./world";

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

const STORE_KEY = "revheadz:cruise";
const WEATHERS: { id: Weather; label: string }[] = [
  { id: "changing", label: "Changing" },
  { id: "clear", label: "Clear" },
  { id: "haze", label: "Haze" },
  { id: "fog", label: "Fog" },
  { id: "rain", label: "Rain" },
];
/** Building the road at the start: this long a frame, so the loading screen never freezes. */
const WARM_SLICE_MS = 12;
/** The loading screen waits this long at most for the model and sounds (they swap in when they land). */
const LOAD_WAIT_MS = 12000;
/** Allows the 220 ms overlay fade to finish before the startup handoff. */
const OVERLAY_SETTLE_MS = 240;
/** Longest the loading screen waits on the engine sounds to decode (they still play once they do). */
const AUDIO_WAIT_MS = 4000;
const STEER_LEFT = ["KeyA", "ArrowLeft"];
const clampUnit = (v: number) => Math.max(-1, Math.min(1, v));
const STEER_RIGHT = ["KeyD", "ArrowRight"];

/** The world you were in: its road, where you'd got to, and your trip so far. */
interface SavedWorld {
  seed: number;
  place: Place;
  tripM: number;
  tripS: number;
}
const WORLD_KEY = "revheadz:cruise-world";

function loadWorld(): SavedWorld | null {
  try {
    const raw = localStorage.getItem(WORLD_KEY);
    return raw ? (JSON.parse(raw) as SavedWorld) : null;
  } catch {
    return null;
  }
}

function saveWorld(w: SavedWorld | null) {
  try {
    if (w) localStorage.setItem(WORLD_KEY, JSON.stringify(w));
    else localStorage.removeItem(WORLD_KEY);
  } catch {
    /* not kept, still drives */
  }
}

/** 1:05:09 or 5:09. */
const duration = (s: number) => {
  const t = Math.floor(s);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const ss = String(t % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
};

/** ?debug&bench=<name>: a fixed route for repeatable measurements (nothing here runs without ?debug). */
const benchOf = () => (typeof window !== "undefined" && new URLSearchParams(location.search).has("debug") ? benchRoute(location.search) : null);

function loadSettings(): Settings {
  const bench = benchOf();
  if (bench) return benchSettings(bench);
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<Settings> & { autoGears?: boolean };
      // the old on/off "auto gears" switch becomes the gearbox choice
      if (!saved.gears && saved.autoGears !== undefined) saved.gears = saved.autoGears ? "auto" : "manual";
      delete saved.autoGears;
      return { ...DEFAULTS, ...saved, camera: cameraModeOf(saved.camera) };
    }
  } catch {
    /* private mode or blocked storage: defaults */
  }
  return DEFAULTS;
}

function saveSettings(s: Settings) {
  if (benchOf()) return;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(s));
  } catch {
    /* not saved, still works */
  }
}

const clock = (h: number) => {
  const m = Math.floor((((h % 24) + 24) % 24) * 60);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

/** Sim, sound and controls for one vehicle; nothing runs until the effect wires it up. */
function createRig(vehicle: VehicleConfig, onPending: (p: boolean) => void) {
  const sim = new Simulation(vehicle);
  // on the open road it drives as the real car does: its engine, weight, aero and drivetrain
  sim.model = roadModel(vehicle);
  const audio = new AudioEngine(vehicle);
  const ambience = new Ambience();
  let startBlocked = true;
  let starting = false;
  const press = () => {
    if (sim.state.ignition === "off" && startBlocked) return;
    audio.unlock(); // inside the tap or key press (autoplay rules)
    ambience.unlock();
    if (sim.state.ignition !== "off") {
      sim.toggleIgnition();
      return;
    }
    if (starting) return;
    starting = true;
    onPending(true);
    trackEvent("ignition_pressed", { vehicle: vehicle.id, mode: "cruise" });
    void audio.whenReady(2500).then(() => {
      starting = false;
      onPending(false);
      if (sim.state.ignition === "off") sim.toggleIgnition();
    });
  };
  const input = new InputManager({ ignition: press, shiftUp: () => sim.shiftUp(), shiftDown: () => sim.shiftDown(), neutral: () => sim.neutral(), reverse: () => sim.reverse() });
  // stable functions for the gauges and buttons (a new one each render would re-subscribe them)
  const subscribe = (fn: SimListener) => sim.subscribe(fn);
  const shiftUp = () => sim.shiftUp();
  const shiftDown = () => sim.shiftDown();
  const neutral = () => sim.neutral();
  const gear = () => sim.state.gear;
  const carAids = chassisOf(vehicle, 4.5).aids;
  const setStartBlocked = (blocked: boolean) => { startBlocked = blocked; };
  return { sim, audio, ambience, input, press, subscribe, shiftUp, shiftDown, neutral, gear, carAids, setStartBlocked };
}

/** How long speed, gear and RPM stay at full strength after the last sign the car is being driven. */
export const CLUSTER_HOLD_MS = 3500;
/** A slide, an impact or the limiter keeps them bright a little longer than plain input does. */
export const CLUSTER_WARNING_HOLD_MS = 2500;

export interface ClusterSample {
  running: boolean;
  throttle: number;
  brake: number;
  speedKmh: number;
  rpm: number;
  limiterRpm: number;
  slide: number;
  wheelspin: number;
  locked: boolean;
  stability: boolean;
}

/** Keyboard, touch, controller and autopilot all end up as throttle or brake on the sim input. */
export function clusterInputHeld(s: ClusterSample): boolean {
  return Math.abs(s.speedKmh) > 3 || (s.running && (s.throttle > 0.05 || s.brake > 0.05));
}

export function clusterWarning(s: ClusterSample): boolean {
  return s.running && (s.locked || s.stability || s.slide > 0.35 || s.wheelspin > 0.2 ||
    (s.limiterRpm > 0 && s.rpm >= s.limiterRpm * 0.97));
}

/** The moment up to which the cluster stays at full strength; an impact or limiter event passes `forced`. */
export function clusterHoldUntil(now: number, until: number, s: ClusterSample, forced = false): number {
  if (forced || clusterWarning(s)) return Math.max(until, now + CLUSTER_WARNING_HOLD_MS);
  if (clusterInputHeld(s)) return Math.max(until, now + CLUSTER_HOLD_MS);
  return until;
}

/** The cluster may dim with the rest of the HUD only once nothing has asked for it. */
export function clusterIdleEligible(now: number, until: number): boolean {
  return now >= until;
}

/**
 * Cruise: drive one of the garage's machines down an endless road through changing country,
 * as the day goes by. Throttle, brakes and gears are the playground's; the scenery, the light,
 * the weather and the cameras are what this mode is about. Client-only (WebGL, Web Audio).
 */
export function canOpenCruisePause(e: KeyboardEvent, root: HTMLElement | null): boolean {
  if (!root || !isPlainEscape(e) || root.ownerDocument.fullscreenElement) return false;
  const target = e.target as Element | null;
  return !target?.closest?.("input:not([type='range']), textarea, select, [contenteditable]:not([contenteditable='false'])") &&
    !root.querySelector("dialog[open], [role='dialog']");
}

export function cruiseEscapeAction(e: KeyboardEvent, root: HTMLElement | null): "open-pause" | "close-picker" | "none" {
  if (e.key !== "Escape" || root?.ownerDocument.fullscreenElement) return "none";
  if (root?.querySelector("dialog[open]")) return "none";
  if (root?.querySelector(".picker-panel[role='dialog']")) return isPlainEscape(e) ? "close-picker" : "none";
  return canOpenCruisePause(e, root) ? "open-pause" : "none";
}

/**
 * Escape belongs to an open vehicle picker, not to the field it happens to be focused in, unless
 * a modal dialog (pause) is open above it, which keeps the key. In fullscreen the browser owns
 * Escape: it is only kept from the picker, whose own handler would otherwise close it as well.
 */
export function handlePickerEscape(e: KeyboardEvent, root: HTMLElement | null, close: () => void): boolean {
  if (e.key !== "Escape" || !root) return false;
  if (root.querySelector("dialog[open]")) return false;
  if (!root.querySelector(".picker-panel[role='dialog']")) return false;
  if (root.ownerDocument.fullscreenElement) {
    e.stopPropagation();
    return true;
  }
  const plain = isPlainEscape(e);
  e.preventDefault();
  e.stopPropagation();
  if (plain) close();
  return true;
}

export default function CruiseView({ vehicle, prev, next, maxKmh, garage }: Props) {
  const router = useRouter();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const [settings, setSettings] = useState<Settings>(() => loadSettings());
  const settingsRef = useRef(settings);
  const [hourShown, setHourShown] = useState(settings.hour);
  const [nightHud, setNightHud] = useState(false);
  const [weatherShown, setWeatherShown] = useState("clear");
  const hourRef = useRef(settings.hour);
  // the road you were on last time, or a new one
  const [seed, setSeed] = useState(() => benchOf()?.seed ?? loadWorld()?.seed ?? 1 + Math.floor(Math.random() * 9999));
  const [loading, setLoading] = useState(true);
  const [load, setLoad] = useState<LoadView>(() => loadView({ road: 0, model: 0, sound: 0 }));
  /** The loading screen stays a moment after loading, fading out over the first frame. */
  const [overlayOn, setOverlayOn] = useState(true);
  const [failure, setFailure] = useState<LoadFailure | null>(null);
  const failed = failure !== null;
  const [slowLoad, setSlowLoad] = useState(false);
  /** Each try at starting the road; a retry is a fresh one, on a fresh canvas. */
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [renderScale, setRenderScale] = useState(1);
  const [idle, setIdle] = useState(false);
  const [clusterLive, setClusterLive] = useState(true);
  const clusterUntil = useRef(0);
  const clusterForce = useRef(false);
  const clusterLiveRef = useRef(true);
  const [hidden, setHidden] = useState(false);
  const [muted, setMuted] = useState(false);
  const [controllerUsed, setControllerUsed] = useState(false);
  const controllerUsedRef = useRef(false);
  const [controllerNote, setControllerNote] = useState(false);
  const controllerNoteTimer = useRef(0);
  const padState = useRef(createPadState());
  const controllerFrame = useRef<(now: number) => Gamepad | null>(() => null);
  const [cameraLabel, setCameraLabel] = useState<string | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [canFullscreen] = useState(() => typeof document !== "undefined" && typeof document.documentElement.requestFullscreen === "function");
  const [adviceShown, setAdviceShown] = useState(100);
  const [setKmh, setSetKmh] = useState(100);
  const setKmhRef = useRef(100);
  const [journey, setJourney] = useState<Journey>(() => migrateJourney(null));
  const journeyRef = useRef<Journey | null>(null);
  const [driveShown, setDriveShown] = useState(() => newDrive(vehicle.name));
  const [leaving, setLeaving] = useState(false);
  const driveRef = useRef(newDrive(vehicle.name));
  const flowRef = useRef(new Flow());
  const saveJourneyRef = useRef(() => undefined as void);
  const pendingLeave = useRef<(() => void) | null>(null);
  const [journeyAccent, setJourneyAccent] = useState("original");
  const toastRef = useRef<HTMLParagraphElement>(null);
  const announcementRef = useRef<HTMLSpanElement>(null);
  const flowGlowRef = useRef<HTMLSpanElement>(null);
  const journeyAccentRef = useRef(vehicle.ui.accent);
  const requestLeave = (leave: () => void) => {
    saveJourneyRef.current();
    if (driveRef.current.metres >= 5000) { pendingLeave.current = leave; setLeaving(true); setSettingsOpen(true); }
    else leave();
  };
  const [trip, setTrip] = useState({ m: 0, s: 0 });
  /** Frames drawn a second, and how fast the screen refreshes. */
  const [fps, setFps] = useState({ now: 0, screen: 60 });
  const startBlocked = overlayOn || failed;
  const [rig] = useState(() => createRig(vehicle, setPending));
  useLayoutEffect(() => { rig.setStartBlocked(startBlocked); }, [rig, startBlocked]);
  useEffect(() => {
    if (loading || !overlayOn || failed) return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = window.setTimeout(() => setOverlayOn(false), reducedMotion ? 0 : OVERLAY_SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [loading, overlayOn, failed]);
  const sceneRef = useRef<CruiseScene | null>(null);
  const autoFullscreenDone = useRef(false);
  const cameraLabelTimer = useRef(0);
  const steerKeys = useRef(new Set<string>());
  /** Touch steering pressure, -1 to 1 from the on-screen arrows. */
  const touchSteer = useRef(0);
  const steerHeld = useRef<SteerHeld>(NO_STEER);
  const steerPressure = useRef({ left: 1, right: 1 });
  const steerStart = useRef({ left: 0, right: 0 });
  const releaseSteer = (dir: -1 | 1) => {
    steerHeld.current = steerHold(steerHeld.current, dir, false);
    touchSteer.current = (steerHeld.current.right ? steerPressure.current.right : 0) - (steerHeld.current.left ? steerPressure.current.left : 0);
  };
  // a phone locked or switched away mid-corner comes back with its hands off the wheel
  useEffect(() => {
    const letGo = () => {
      if (document.visibilityState === "visible") return;
      steerHeld.current = NO_STEER;
      touchSteer.current = 0;
    };
    document.addEventListener("visibilitychange", letGo);
    return () => document.removeEventListener("visibilitychange", letGo);
  }, []);
  /** Phones with tilt steering on: the phone turned like a wheel, -1 to 1. */
  const tiltSteerRef = useRef(0);
  useTiltSteer(settings.steering === "tilt", tiltSteerRef);
  const gripRef = useRef<HTMLParagraphElement>(null);
  const mapRef = useRef<HTMLCanvasElement>(null);
  /** The "turn around" banner (set straight from the frame loop, not through React). */
  const warnRef = useRef<HTMLDivElement>(null);
  /** This car's odometer, km (counted every frame, shown a few times a second). */
  const odoRef = useRef(0);
  const [odo, setOdo] = useState(0);
  const [stalled, setStalled] = useState(false);
  const [hintRouter] = useState(() => new DriveHintRouter(new DriveHintMachine()));
  const hintState = useSyncExternalStore(hintRouter.subscribe, hintRouter.getSnapshot, hintRouter.getSnapshot);
  const driveReady = !loading && !overlayOn && !failed;
  const hintGateRef = useRef<HintGate>({ loaded: false, paused: true, hidden: false, failed: false });
  useLayoutEffect(() => {
    hintGateRef.current = { loaded: driveReady, paused: settingsOpen, hidden, failed };
  }, [driveReady, settingsOpen, hidden, failed]);
  const noteHint = (id: HintId) => {
    hintRouter.action(id, hintGateRef.current);
  };
  /** The device to teach when nothing else has been used: the touch controls on phones, the keyboard elsewhere. */
  const restingDevice = (): HintDevice => (window.matchMedia("(pointer: coarse)").matches ? "touch" : "keyboard");
  useEffect(() => {
    hintRouter.setDevice(restingDevice());
  }, [hintRouter]);
  useEffect(() => {
    hintRouter.setTilt(settings.steering === "tilt");
  }, [hintRouter, settings.steering]);

  const update = (patch: Partial<Settings>) => {
    const next = { ...settingsRef.current, ...patch };
    if (patch.hour !== undefined) {
      hourRef.current = patch.hour;
      setHourShown(patch.hour);
    }
    settingsRef.current = next;
    setSettings(next);
    saveSettings({ ...next, hour: hourRef.current });
  };

  useEffect(() => { if (settingsOpen) saveJourneyRef.current(); }, [settingsOpen]);

  const toggleMute = () => setMuted((m) => !m);
  // the sound settings (and mute over them)
  useEffect(() => {
    rig.audio.setVolume(muted ? 0 : settings.engineVolume * (settingsOpen ? 0.12 : 1));
    rig.ambience.setVolume(muted ? 0 : settings.worldVolume);
  }, [rig, muted, settings.engineVolume, settings.worldVolume, settingsOpen]);
  useEffect(() => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => sceneRef.current?.setPaused(settingsOpen, motion.matches);
    apply();
    if (settingsOpen) {
      rig.input.detach();
      steerKeys.current.clear();
      steerHeld.current = NO_STEER;
      touchSteer.current = 0;
    } else rig.input.attach();
    motion.addEventListener("change", apply);
    return () => motion.removeEventListener("change", apply);
  }, [settingsOpen, rig, seed]);
  // the graphics settings, as they change
  useEffect(() => {
    sceneRef.current?.setGraphics(graphicsOf(settings));
  }, [settings]);
  useEffect(() => {
    const onFullscreen = () => setFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFullscreen);
    return () => {
      document.removeEventListener("fullscreenchange", onFullscreen);
      window.clearTimeout(cameraLabelTimer.current);
    };
  }, []);
  const toggleFullscreen = () => {
    if (typeof document.documentElement.requestFullscreen !== "function") return;
    if (document.fullscreenElement) void document.exitFullscreen?.();
    else
      void document.documentElement
        .requestFullscreen?.()
        // phones: hold it sideways while fullscreen (Android allows the lock; elsewhere it just fails)
        .then(() => (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock?.("landscape"))
        .catch(() => undefined);
  };
  const requestAutoFullscreen = () => {
    if (autoFullscreenDone.current) return;
    if (!window.matchMedia("(pointer: coarse)").matches) return;
    if (typeof document.documentElement.requestFullscreen !== "function") return;
    autoFullscreenDone.current = true;
    void document.documentElement.requestFullscreen().catch(() => undefined);
  };
  const showCameraLabel = (camera: Settings["camera"]) => {
    window.clearTimeout(cameraLabelTimer.current);
    setCameraLabel(CAMERA_LABEL[camera]);
    cameraLabelTimer.current = window.setTimeout(() => setCameraLabel(null), 1200);
  };
  const cycleCamera = () => {
    const camera = nextCameraMode(settingsRef.current.camera);
    update({ camera });
    showCameraLabel(camera);
    noteHint("camera");
  };
  const recoverToRoad = () => {
    const scene = sceneRef.current;
    if (!scene) return;
    scene.resetToRoad();
    noteHint("recovery");
  };
  useEffect(() => {
    const otherInput = (e?: Event) => {
      controllerUsedRef.current = false;
      setControllerUsed(false);
      rig.input.setController(0, 0, false);
      if (!e?.isTrusted) return;
      if (e.type === "keydown") {
        const target = e.target instanceof HTMLElement ? e.target : null;
        const typing = target && (target.isContentEditable || target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && target.type !== "range"));
        if (!typing) hintRouter.setDevice("keyboard");
      } else if (e.type === "pointerdown") {
        const type = (e as PointerEvent).pointerType;
        if (type === "touch" || type === "pen") hintRouter.setDevice("touch");
      }
    };
    const connected = (e: GamepadEvent) => {
      if (e.gamepad.mapping !== "standard") return;
      window.clearTimeout(controllerNoteTimer.current);
      setControllerNote(true);
      controllerNoteTimer.current = window.setTimeout(() => setControllerNote(false), 2500);
    };
    const disconnected = (e: GamepadEvent) => {
      if (e.gamepad.index !== padState.current.index) return;
      readPad(null, padState.current);
      otherInput();
      hintRouter.deviceLost("controller", restingDevice());
    };
    window.addEventListener("keydown", otherInput, true);
    window.addEventListener("pointerdown", otherInput, true);
    window.addEventListener("gamepadconnected", connected);
    window.addEventListener("gamepaddisconnected", disconnected);
    window.addEventListener("blur", otherInput);
    return () => {
      window.clearTimeout(controllerNoteTimer.current);
      window.removeEventListener("keydown", otherInput, true);
      window.removeEventListener("pointerdown", otherInput, true);
      window.removeEventListener("gamepadconnected", connected);
      window.removeEventListener("gamepaddisconnected", disconnected);
      window.removeEventListener("blur", otherInput);
      rig.input.setController(0, 0, false);
    };
  }, [rig, hintRouter]);
  const lastLampTap = useRef(-Infinity);
  const toggleLamps = () => {
    const scene = sceneRef.current;
    const s = settingsRef.current;
    if (scene) update({ headlights: toggleHeadlights(s.headlights, scene.sunElevation, scene.weather) });
  };
  const toggleBeam = () => update({ beam: settingsRef.current.beam === "low" ? "high" : "low", headlights: "on" });
  useEffect(() => {
    controllerFrame.current = () => {
      let pad: Gamepad | null = null;
      if (document.hasFocus() && document.visibilityState === "visible") {
        const pads = navigator.getGamepads?.();
        if (pads) {
          for (let i = 0; i < pads.length; i++) {
            const candidate = pads[i];
            if (candidate?.connected && candidate.mapping === "standard") {
              if (!pad || candidate.index === padState.current.index) pad = candidate;
            }
          }
        }
      }
      const state = padState.current;
      const previousIndex = state.index;
      readPad(pad, state);
      if (!pad) {
        rig.input.setController(0, 0, false);
        if (previousIndex >= 0) {
          controllerUsedRef.current = false;
          setControllerUsed(false);
          if (document.hasFocus() && document.visibilityState === "visible") hintRouter.deviceLost("controller", restingDevice());
        }
        return null;
      }
      if (state.active) {
        if (!controllerUsedRef.current) {
          controllerUsedRef.current = true;
          setControllerUsed(true);
          steerHeld.current = NO_STEER;
          touchSteer.current = 0;
          rig.input.setTouchThrottle(0);
          rig.input.setTouchBrake(false);
        }
        setIdle(false);
      }
      if (!settingsOpen) hintRouter.pad(state, hintGateRef.current, settingsRef.current.autopilot);
      if (!controllerUsedRef.current) return null;
      const pressed = state.pressed;
      if (pressed & PAD.menu) {
        if (!settingsOpen) hintRouter.action("pause", hintGateRef.current);
        sceneRef.current?.setPaused(!settingsOpen);
        setSettingsOpen(!settingsOpen);
      } else if (settingsOpen && pressed) {
        controllerMenu(pressed);
      } else {
        if (pressed & PAD.up) rig.shiftUp();
        if (pressed & PAD.down) rig.shiftDown();
        if (pressed & PAD.camera) cycleCamera();
        if (pressed & PAD.back) recoverToRoad();
        if (pressed & PAD.ignition) rig.press();
        if (pressed & PAD.headlights) toggleLamps();
        if (pressed & PAD.beam) toggleBeam();
      }
      rig.input.setController(settingsOpen ? 0 : state.throttle, settingsOpen ? 0 : state.brake, !settingsOpen && Boolean(state.held & PAD.handbrake));
      return pad;
    };
  });

  // App keys (driving keys live in InputManager): steering, camera, autopilot, gears, HUD, sound, car.
  const keyActions = useRef<(e: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    keyActions.current = (e: KeyboardEvent) => {
      const s = settingsRef.current;
      hintRouter.keyDown(e, hintGateRef.current, s.autopilot);
      if (e.code === "KeyC") cycleCamera();
      else if (e.code === "KeyT") update({ autopilot: !s.autopilot });
      else if (e.code === "KeyG") update({ gears: s.gears === "auto" ? "manual" : "auto" });
      else if (e.code === "KeyB") recoverToRoad();
      else if (e.code === "KeyL") {
        const now = performance.now();
        if (now - lastLampTap.current < 300) { toggleBeam(); lastLampTap.current = -Infinity; }
        else { toggleLamps(); lastLampTap.current = now; }
      }
      else if (e.code === "KeyH") toggleBeam();
      else if (e.code === "KeyU") setHidden((h) => !h);
      else if (e.code === "KeyO") {
        hintRouter.action("pause", hintGateRef.current);
        setSettingsOpen((o) => !o);
      } else if (e.code === "KeyM") toggleMute();
      else if (e.code === "KeyF") toggleFullscreen();
      else if (e.code === "BracketLeft") requestLeave(() => router.push(`/cruise/${prev.id}`));
      else if (e.code === "BracketRight") requestLeave(() => router.push(`/cruise/${next.id}`));
    };
  });
  useEffect(() => {
    // Capture first: the picker's own search field stops propagation, so a key that belongs
    // to the panel as a whole has to be claimed before it reaches that field.
    const pickerEscape = (e: KeyboardEvent) => {
      handlePickerEscape(e, mainRef.current, () => mainRef.current?.querySelector<HTMLButtonElement>(".picker-trigger")?.click());
    };
    const down = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (cruiseEscapeAction(e, mainRef.current) === "open-pause") {
          e.preventDefault();
          hintRouter.action("pause", hintGateRef.current);
          setSettingsOpen(true);
        }
        return;
      }
      if ((e.target as HTMLElement).closest("dialog")) return;
      if (e.target instanceof HTMLInputElement && e.target.type !== "range") return;
      if ([...STEER_LEFT, ...STEER_RIGHT].includes(e.code)) {
        steerKeys.current.add(e.code);
        e.preventDefault();
      }
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
      keyActions.current(e);
    };
    const up = (e: KeyboardEvent) => steerKeys.current.delete(e.code);
    const blur = () => steerKeys.current.clear();
    window.addEventListener("keydown", pickerEscape, true);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", pickerEscape, true);
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [hintRouter]);

  // the HUD steps aside when nothing has moved for a few seconds
  useEffect(() => {
    let timer = 0;
    const wake = () => {
      setIdle(false);
      clearTimeout(timer);
      timer = window.setTimeout(() => setIdle(true), 3500);
    };
    wake();
    const events = ["pointermove", "pointerdown", "keydown"] as const;
    events.forEach((ev) => window.addEventListener(ev, wake));
    return () => {
      clearTimeout(timer);
      events.forEach((ev) => window.removeEventListener(ev, wake));
    };
  }, []);

  // sound, controls and the sim's lifetime follow the car
  useEffect(() => {
    const { sim, audio, ambience, input } = rig;
    audio.attach();
    input.attach();
    const off = sim.subscribe((e) => {
      audio.handleEvent(e);
      if (e.type === "stall") {
        setStalled(true);
        navigator.vibrate?.([30, 40, 60]);
      }
      if (e.type === "start") setStalled(false);
      if (e.type === "shift") navigator.vibrate?.(12);
      // fire from the exhaust
      if (e.type === "backfire") sceneRef.current?.burst("bang");
      else if (e.type === "crackle" || e.type === "limiter") sceneRef.current?.burst("pop");
      if (e.type === "limiter") clusterForce.current = true;
      else if (e.type === "shiftCrack") sceneRef.current?.burst("crack");
    });
    const onVis = () => ambience.suspend(document.hidden);
    document.addEventListener("visibilitychange", onVis);
    const startedAt = performance.now();
    return () => {
      off();
      input.detach();
      audio.dispose();
      ambience.dispose();
      document.removeEventListener("visibilitychange", onVis);
      trackEvent("cruise_seconds", { vehicle: vehicle.id, seconds: Math.round((performance.now() - startedAt) / 1000) });
    };
  }, [rig, vehicle.id]);

  // the scene: built per car and per road, then driven every frame
  useEffect(() => {
    if (!journeyRef.current) {
      try { journeyRef.current = loadJourney(localStorage); } catch { journeyRef.current = migrateJourney(null); }
      setJourneyAccent(journeyRef.current.accent);
    }
    const journey = journeyRef.current;
    const canvas = canvasRef.current!;
    let scene: CruiseScene;
    try {
      scene = new CruiseScene(canvas, vehicle, seed);
    } catch (err) {
      // no WebGL (switched off, or a very old device): say so instead of a black screen
      console.error(err);
      const t = window.setTimeout(() => setFailure("unsupported"), 0);
      return () => clearTimeout(t);
    }
    sceneRef.current = scene;
    // this attempt ends in exactly one way: the first frame, a failure, or being replaced or left
    let cancelled = false;
    let failedHere = false;
    let warm = 0;
    let raf = 0;
    let modelWanted = true;
    const watch = createLoadWatch({
      isLost: () => scene.renderer.getContext().isContextLost(),
      hidden: Boolean(document.hidden),
      onSlow: setSlowLoad,
      onFail: (kind) => {
        failedHere = true;
        cancelled = true;
        modelWanted = false;
        cancelAnimationFrame(warm);
        cancelAnimationFrame(raf);
        console.warn(`Cruise start given up (${kind})`);
        setSlowLoad(false);
        setFailure(kind);
      },
    });
    // what the loading screen waits for: the road, the car's own model and its engine sounds
    const parts: Required<LoadParts> = { road: 0, model: hasAuthoredModel(vehicle) ? 0 : 1, sound: 0, lighting: 0, audio: 0, compiled: 0, presented: 0, preparing: false };
    const onModelBytes = (share: number) => {
      if (parts.model < 1) parts.model = Math.min(0.99, share);
    };
    void loadCarModel(vehicle, onModelBytes).then((m) => {
      parts.model = 1;
      if (!m) return;
      if (!modelWanted) return m.dispose();
      // (after the loading screen, it swaps in for the built-in body the moment it lands)
      scene.setCarModel(m);
      if (ready) void scene.precompile(false);
    });
    scene.timings.enabled = process.env.NODE_ENV !== "production" || new URLSearchParams(location.search).has("debug");
    let audioAt = scene.timings.start();
    rig.audio.prepare();
    scene.timings.end("audioGraph", audioAt);
    audioAt = scene.timings.start();
    rig.ambience.prepare();
    scene.timings.end("ambienceGraph", audioAt);
    void rig.audio.download((done, total) => (parts.sound = total ? done / total : 1)).then(() => (parts.sound = 1));
    scene.setGraphics(graphicsOf(settingsRef.current));
    // in development, or with ?debug in the address: lets a test drive measure the renderer
    if (process.env.NODE_ENV !== "production" || new URLSearchParams(location.search).has("debug")) {
      (window as unknown as { __cruise?: CruiseScene }).__cruise = scene;
      const debug = new URLSearchParams(location.search).has("debug");
      if (debug) scene.enableGpuProfiling();
      (window as unknown as { __bench?: object }).__bench = {
        reset: () => scene.timings.reset(),
        report: () => ({
          ...benchReport(scene.timings),
          gpuMs: scene.gpuTimer?.mean() ?? null,
          latePrograms: scene.programWatch?.late ?? null,
          environments: scene.envWatch?.report() ?? null,
          ...scene.counters(),
          graphics: { ...scene.graphics(), preset: presetOf(settingsRef.current) },
        }),
      };
    }
    const { sim, audio, ambience, input } = rig;
    const tyreSound: TyreSound = { slide: 0, surface: "road" };
    const resize = () => scene.resize(canvas.clientWidth || 1, canvas.clientHeight || 1, Math.min(window.devicePixelRatio || 1, maxPixelRatio()));
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    let last = 0;
    let lastShift = 0;
    let lastUi = 0;
    const clusterSample: ClusterSample = {
      running: false, throttle: 0, brake: 0, speedKmh: 0, rpm: 0, limiterRpm: vehicle.engine.limiterRpm,
      slide: 0, wheelspin: 0, locked: false, stability: false,
    };
    const hold = new SpeedHold();
    // back where you left off, on the same road
    const bench = benchOf();
    const was = bench ? null : loadWorld();
    let tripS = 0;
    if (bench) setKmhRef.current = bench.kmh;
    if (was && was.seed === seed) {
      scene.restore(was.place);
      scene.trip = was.tripM;
      tripS = was.tripS;
    }
    odoRef.current = Math.max(loadOdometer(vehicle.id), journey.cars[vehicle.id] ?? 0);
    journey.cars[vehicle.id] = odoRef.current;
    driveRef.current = newDrive(vehicle.name);
    flowRef.current = new Flow();
    const drive = driveRef.current;
    const flow = flowRef.current;
    const mapScratch = minimapScratch();
    let advice = 100;
    let lastAdvice = -Infinity;
    const initialKm = totalKm(journey);
    let previousKm = initialKm;
    let rewardLevel = ACCENTS.filter((a) => journey.bestFlow >= a.seconds).length;
    let lastMap = 0;
    let suppressed = false;
    let presentationAt = Infinity;
    const toast = toastRef.current;
    const announcement = announcementRef.current;
    const announcements = new JourneyAnnouncements((text) => {
      if (text !== null && toast) toast.textContent = text;
      toast?.toggleAttribute("data-visible", text !== null);
      if (announcement) announcement.textContent = text ?? "";
    });
    const save = () => {
      const saveAt = scene.timings.start();
      recordDrive(journey, drive);
      setDriveShown({ ...drive, places: [...drive.places], placeIds: [...drive.placeIds] });
      setJourney({ ...journey, cars: { ...journey.cars }, places: { ...journey.places } });
      try { saveJourney(localStorage, journey); } catch {}
      saveOdometer(vehicle.id, odoRef.current);
      if (!bench) saveWorld({ seed, place: scene.placeNow, tripM: scene.trip, tripS });
      void saveTiles(seed, scene.takeFreshTiles());
      scene.timings.end("save", saveAt);
    };
    saveJourneyRef.current = save;
    // load the map kept from earlier visits, then build the rest a slice a frame (behind the
    // loading screen, which keeps moving), wait for the model and sounds, and compile the shaders
    let ready = false;
    const start = scene.placeNow;
    const loadStart = performance.now();
    let shown = -1;
    let shownStage = "";
    let presented = false;
    let best = 0;
    const tracker = createLoadTracker();
    const publish = () => {
      const view = tracker.view(parts);
      if (view.share > best) {
        best = view.share;
        watch.progress();
      }
      const pct = Math.floor(view.share * 100);
      if (pct !== shown || view.stage !== shownStage) {
        shown = pct;
        shownStage = view.stage;
        setLoad(view);
      }
    };
    // each step waits as long as it healthily takes; a lost context, a failure or a long silence
    // ends the attempt instead of letting a half-prepared road start
    const reveal = async () => {
      parts.preparing = true;
      publish();
      if (!(await watch.wait(scene.prepareLighting())) || cancelled) return;
      parts.lighting = 1;
      publish();
      if (!(await watch.wait(audio.whenReady(AUDIO_WAIT_MS))) || cancelled) return;
      parts.audio = 1;
      publish();
      if (!(await watch.wait(scene.precompile())) || cancelled) return;
      parts.compiled = 1;
      publish();
      ready = true;
      // loading stays up (and the engine stays blocked) until the first frame has been drawn
      last = performance.now();
      raf = requestAnimationFrame(tick);
    };
    void watch.wait(loadTiles<TileData>(seed, World.keysAround(start.x, start.z, RANGES[settingsRef.current.distance].ring)).then((tiles) => {
      if (cancelled) return;
      scene.primeTiles(tiles);
      let left = -1;
      let total = 1;
      const step = () => {
        if (cancelled) return;
        if (left !== 0) {
          const s = settingsRef.current;
          const first = left < 0;
          const before = left;
          try {
            left = scene.warmStep({ hour: hourRef.current, weather: s.weather, camera: s.camera, season: s.season, seasonCycle: s.seasonCycle, headlights: s.headlights, beam: s.beam }, WARM_SLICE_MS, first);
          } catch (err) {
            console.error(err);
            watch.fail("rejected");
            return;
          }
          if (first) total = left + 1;
          if (first || left < before) watch.progress();
          parts.road = 1 - left / total;
        }
        publish();
        const waited = performance.now() - loadStart > LOAD_WAIT_MS;
        if (left === 0 && ((parts.model === 1 && parts.sound === 1) || waited)) {
          void reveal();
          return;
        }
        warm = requestAnimationFrame(step);
      };
      warm = requestAnimationFrame(step);
    }));
    let lastSave = performance.now();
    const gate = new FrameGate();
    let frames = 0;
    let fpsAt = performance.now();
    let lastGrip = 0;
    let filteredSteer = 0;
    let lastRumble = 0;
    const rumbleOptions = { duration: 90, startDelay: 0, weakMagnitude: 0.18, strongMagnitude: 0.08 };
    const ignoreRumble = () => undefined;
    let driveTime = performance.now() / 1000;

    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const pad = controllerFrame.current(now);
      const s = settingsRef.current;
      // the chosen frame rate: on a screen faster than it, some refreshes are skipped
      const cap = s.fps === "max" ? 0 : Number(s.fps);
      if (!gate.tick(now, cap)) return;
      scene.pace(now - last, gate.targetMs(cap));
      // clamped at 0: a frame's timestamp can be a little before the performance.now() it started from
      const frameDt = Math.max(0, (now - last) / 1000);
      const dt = bench ? (scene.paused ? 0 : BENCH_DT) : scene.simulationDelta(frameDt);
      last = now;
      frames++;
      scene.timings.tick(now);
      const simAt = scene.timings.start();
      if (!scene.paused) {
        driveTime += dt;
        input.apply(sim.input, now);
        const running = sim.state.ignition === "running";
        if (s.autopilot && running) {
          // W and S set the speed it holds; it slows for bends it can see coming
          const nudge = (input.levels(now).throttle > 0.5 ? 1 : 0) - (input.levels(now).brake > 0.5 ? 1 : 0);
          if (nudge) {
            setKmhRef.current = Math.min(Math.max(30, setKmhRef.current + nudge * 40 * dt), Math.min(320, maxKmh));
          }
          const target = safeSpeedKmh(scene.bendAhead(260), setKmhRef.current);
          const c = hold.update(sim.state.speedKmh, target, dt);
          sim.input.throttle = c.throttle;
          sim.input.brake = c.brake;
        }
        if (s.autopilot || s.gears === "auto") lastShift = autoShift(sim, vehicle, sim.input.throttle, driveTime, lastShift, scene.lateralAccel);
        // the autopilot steers along its lane; otherwise the wheel is all yours
        scene.syncAutoSteer(s.autopilot, running);
        const under = scene.surface;
        const aids = s.aidsAsBuilt ? scene.carAids : s.aids;
        scene.aids = aids;
        sim.input.tc = aids.tc;
        sim.input.abs = aids.abs;
        sim.input.grade = scene.grade;
        // what the tyres can put down here, and take on the brakes (grip, weight on the wheels, slope)
        sim.input.traction = scene.traction;
        sim.input.brakeGrip = scene.brakeGrip;
        // with a clutch pedal and you on the gears, it can stall
        sim.canStall = s.gears === "manual" && !s.autopilot;
        // soft ground drags at the wheels (water much more, and deep water stops you dead), and the
        // tyres take speed off through bends and slides
        const soft = under.blocked ? 1.2 : under.depth > 0 ? 0.35 : under.offRoad ? 0.07 : 0;
        const mass = sim.model?.massKg ?? vehicle.dynamics.massKg;
        sim.input.resist = soft * 9.81 * mass * Math.min(1, sim.state.speedKmh / 15 + (under.blocked ? 1 : 0)) + scene.scrub;
        // stability control cuts the power while it's catching the car
        if (scene.escActive) sim.input.throttle *= 0.4;
        sim.advance(dt);
        if (sim.state.speedKmh > 1) tripS += dt;
        advanceJourney(journey, drive, vehicle.id, sim.state.speedKmh, dt);
        odoRef.current = journey.cars[vehicle.id];
        audio.update(sim.state);
        if (s.cycle) hourRef.current = (hourRef.current + dt * HOURS_PER_S) % 24;
        {
          const u = scene.surface;
          const surface = u.depth > 0.05 ? "water" : u.offRoad ? "loose" : "road";
          const place = scene.soundPlace;
          audio.setEnclosure(enclosureReverb(place.overhead, place.wall));
          tyreSound.slide = Math.max(u.slide, Math.max(0, (sim.state.wheelspin ?? 0) - 0.2), sim.state.locked ? 0.8 : 0);
          tyreSound.surface = surface;
          tyreSound.roadSurface = scene.roadFeedback.surface;
          tyreSound.rumble = scene.roadFeedback.rumble;
          tyreSound.joint = scene.roadFeedback.joint;
          ambience.update(sim.state.speedKmh, scene.weather.rain, tyreSound, scene.weather.wet, scene.weather.snow ?? 0, s.camera === "hood", place.passing);
        }
        const keys = steerKeys.current;
        if (tiltSteerRef.current) hintRouter.tiltSteer(tiltSteerRef.current, hintGateRef.current, s.autopilot);
        const targetSteer = clampUnit((STEER_RIGHT.some((k) => keys.has(k)) ? 1 : 0) - (STEER_LEFT.some((k) => keys.has(k)) ? 1 : 0) + (controllerUsedRef.current ? padState.current.steer : touchSteer.current + tiltSteerRef.current));
        filteredSteer = filterSteering(filteredSteer, targetSteer, sim.state.speedKmh / 3.6, dt);
      }
      scene.timings.end("sim", simAt);
      const runningNow = sim.state.ignition === "running";
      if (controllerUsedRef.current && !scene.paused) {
        const pad = padState.current;
        if (pad.lookX || pad.lookY) scene.nudgeOrbit(pad.lookX * dt * 240, pad.lookY * dt * 180);
      }
      const previousS = scene.s;
      const reverse = sim.state.gear === -1;
      const drivingFrame = !scene.paused;
      scene.frame(scene.paused ? frameDt : dt, {
        speedKmh: sim.state.speedKmh, reverse,
        throttle: sim.input.throttle, brake: sim.input.brake, wheelspin: sim.state.wheelspin ?? 0,
        locked: Boolean(sim.state.locked), handbrake: sim.input.handbrake, steer: filteredSteer, ignition: runningNow, shiftImpulse: sim.state.shiftImpulse,
      }, { hour: hourRef.current, hourCycle: s.cycle, weather: s.weather, camera: s.camera, season: s.season, seasonCycle: s.seasonCycle, headlights: s.headlights, beam: s.beam });
      const contextLive = presented || !scene.renderer.getContext().isContextLost();
      if (!presented && contextLive) watch.progress();
      if (!presented && drivingFrame && !scene.paused && contextLive) {
        presented = true;
        parts.presented = 1;
        publish();
        watch.finish();
        if (bench && bench.kmh > 0) rig.press();
        setLoading(false);
        presentationAt = now + OVERLAY_SETTLE_MS;
      }
      if (!scene.paused && !reverse && scene.s + 100 < previousS) announcements.reset();
      // heading back down the road, or up to where it's closed: tell them to turn round
      const warnEl = warnRef.current;
      if (warnEl && warnEl.dataset.kind !== (scene.warning ?? "")) {
        warnEl.dataset.kind = scene.warning ?? "";
        warnEl.lastElementChild!.textContent = scene.warning === "closed" ? "Road closed behind you. Turn around" : scene.warning === "wrong-way" ? "Wrong way. Turn around" : "";
      }
      // the map, fifteen times a second
      if (mapRef.current && now - lastMap > 66) {
        lastMap = now;
        const landmarkAt = scene.timings.start();
        scene.journeyScenery.update(scene.s, 0.5);
        scene.timings.end("landmarks", landmarkAt);
        const forward = !scene.paused && !reverse && scene.journeyOnRoad && scene.s > previousS;
        drawMinimap(mapRef.current, scene.route(), journeyAccentRef.current, scene.journeyScenery.landmarks, forward, mapScratch);
      }
      // a knock against a guardrail costs the speed it cost, and sounds like it
      const hit = scene.takeImpact();
      if (hit) {
        sim.bump(hit.share);
        ambience.impact(hit.strength);
        if (hit.strength > 4) navigator.vibrate?.(Math.min(120, hit.strength * 8));
      }
      if (!scene.paused) {
        clusterSample.running = runningNow;
        clusterSample.throttle = sim.input.throttle;
        clusterSample.brake = sim.input.brake;
        clusterSample.speedKmh = sim.state.speedKmh;
        clusterSample.rpm = sim.state.rpm;
        clusterSample.slide = scene.surface.slide;
        clusterSample.wheelspin = sim.state.wheelspin ?? 0;
        clusterSample.locked = Boolean(sim.state.locked);
        clusterSample.stability = scene.escActive;
        clusterUntil.current = clusterHoldUntil(now, clusterUntil.current, clusterSample, Boolean(hit) || clusterForce.current);
        clusterForce.current = false;
      }
      const live = !clusterIdleEligible(now, clusterUntil.current);
      if (live !== clusterLiveRef.current) {
        clusterLiveRef.current = live;
        setClusterLive(live);
      }
      if (pad && !scene.paused && s.controllerRumble && now - lastRumble > 500 &&
          ((hit && hit.strength > 4) || scene.rumbleSurface && sim.state.speedKmh > 20)) {
        lastRumble = now;
        try {
          void pad.vibrationActuator?.playEffect("dual-rumble", rumbleOptions).catch(ignoreRumble);
        } catch {}
      }
      let earned = false;
      if (!scene.paused) {
        if (now - lastAdvice > 200) {
          advice = safeSpeedKmh(scene.bendAhead(260), 100);
          lastAdvice = now;
        }
        flow.step(dt, sim.state.speedKmh, advice, filteredSteer,
          !s.autopilot && runningNow && scene.journeySmooth && !sim.state.locked && !scene.warning,
          Boolean(hit));
        drive.bestFlow = flow.best;
        const journeyAt = scene.timings.start();
        const discovery = passLandmarks(journey, drive, scene.journeyScenery.landmarks, previousS, scene.s, scene.journeyOnRoad, reverse);
        if (discovery) {
          announcements.enqueue(journey.places[discovery.id], true);
          earned = true;
        }
        scene.timings.end("journey", journeyAt);
      }
      const suppress = scene.paused || Boolean(scene.warning) || !runningNow ||
        now < presentationAt || mainRef.current?.dataset.hidden === "1";
      if (suppress !== suppressed) {
        suppressed = suppress;
        toast?.toggleAttribute("data-suppressed", suppressed);
      }
      announcements.update(now, suppressed);
      if (!scene.paused) {
        const km = initialKm + drive.metres / 1000;
        const milestone = crossedMilestone(previousKm, km);
        previousKm = km;
        if (milestone) {
          announcements.enqueue(`${milestone.toLocaleString("en-US")} km of open road · Journey milestone`);
          earned = true;
        }
        while (rewardLevel < ACCENTS.length && flow.best >= ACCENTS[rewardLevel].seconds) {
          announcements.enqueue(`${ACCENTS[rewardLevel].name} · A new HUD colour in Journey`);
          rewardLevel++;
          earned = true;
        }
        journey.bestFlow = Math.max(journey.bestFlow, drive.bestFlow);
      }
      if (earned) {
        try { saveJourney(localStorage, journey); } catch {}
      }
      // grip readout: what's underfoot, how grippy it is for this car, and any wheelspin or slide
      const gripEl = gripRef.current;
      if (gripEl && now - lastGrip > 120) {
        lastGrip = now;
        const g = scene.gripInfo;
        const spin = (sim.state.wheelspin ?? 0) > 0.2;
        const slide = scene.surface.slide > 0.35;
        const text = `${g.name} grip ×${g.factor.toFixed(2)}`;
        if (gripEl.dataset.text !== text) {
          gripEl.dataset.text = text;
          gripEl.firstChild!.textContent = text;
        }
        const warn = sim.state.locked ? "Wheels locked" : spin ? "Wheelspin" : slide ? "Sliding" : "";
        if (gripEl.dataset.warn !== warn) {
          gripEl.dataset.warn = warn;
          (gripEl.children[1] as HTMLElement).textContent = warn;
        }
        // the dash lights: each one flickers on while its aid is working
        const lights = gripEl.lastElementChild as HTMLElement;
        const on = [sim.state.abs, (s.aidsAsBuilt ? scene.carAids : s.aids).tc && (sim.state.wheelspin ?? 0) > 0.04, scene.escActive];
        on.forEach((lit, i) => (lights.children[i] as HTMLElement).classList.toggle("lit", Boolean(lit)));
      }
      // the slow-moving numbers on screen: a few times a second is plenty
      if (now - lastUi > 400) {
        lastUi = now;
        const glow = String(flow.value);
        if (flowGlowRef.current && flowGlowRef.current.style.opacity !== glow) flowGlowRef.current.style.opacity = glow;
        setHourShown(hourRef.current);
        setNightHud(scene.night >= 0.5);
        setWeatherShown(scene.weather.label);
        setTrip(keepIfSame({ m: scene.trip, s: tripS }));
        setAdviceShown(Math.round(advice / 5) * 5);
        setSetKmh(Math.round(setKmhRef.current));
        setFps(keepIfSame({ now: Math.round((frames * 1000) / Math.max(1, now - fpsAt)), screen: Math.round(1000 / gate.screenMs) }));
        setRenderScale(scene.renderScale);
        setOdo(odoRef.current);
        frames = 0;
        fpsAt = now;
      }
      if (now - lastSave > 30_000) {
        lastSave = now;
        save();
      }
    };

    // camera orbit: drag on the scene
    let drag: { x: number; y: number; id: number } | null = null;
    const pd = (e: PointerEvent) => {
      if (drag || scene.paused || (e.pointerType === "mouse" && e.button !== 0 && e.button !== 2)) return;
      drag = { x: e.clientX, y: e.clientY, id: e.pointerId };
      canvas.setPointerCapture(e.pointerId);
    };
    const pm = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      scene.nudgeOrbit(e.clientX - drag.x, e.clientY - drag.y);
      drag.x = e.clientX;
      drag.y = e.clientY;
    };
    const pu = (e: PointerEvent) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
      drag = null;
    };
    const context = (e: Event) => e.preventDefault();
    canvas.addEventListener("contextmenu", context);
    canvas.addEventListener("pointercancel", pu);
    canvas.addEventListener("lostpointercapture", pu);
    canvas.addEventListener("pointerdown", pd);
    window.addEventListener("pointermove", pm);
    window.addEventListener("pointerup", pu);

    const onHide = () => {
      watch.setHidden(Boolean(document.hidden));
      if (document.hidden && !failedHere) save();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", save);
    return () => {
      watch.cancel();
      modelWanted = false;
      cancelled = true;
      cancelAnimationFrame(warm);
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", save);
      // (not before the world was even built, nor after a start that was given up: that would save the start)
      if (ready && !failedHere) save();
      cancelAnimationFrame(raf);
      toast?.removeAttribute("data-visible");
      toast?.removeAttribute("data-suppressed");
      if (announcement) announcement.textContent = "";
      ro.disconnect();
      canvas.removeEventListener("contextmenu", context);
      canvas.removeEventListener("pointercancel", pu);
      canvas.removeEventListener("lostpointercapture", pu);
      canvas.removeEventListener("pointerdown", pd);
      window.removeEventListener("pointermove", pm);
      window.removeEventListener("pointerup", pu);
      saveSettings({ ...settingsRef.current, hour: hourRef.current });
      scene.dispose();
      // a given-up start lets its graphics context go now, rather than whenever the old canvas is collected
      if (failedHere) {
        try { scene.renderer.forceContextLoss(); } catch {}
      }
      if (sceneRef.current === scene) sceneRef.current = null;
    };
  }, [rig, vehicle, seed, maxKmh, attempt, hintRouter]);

  useGestureResume(() => {
    if (rig.audio.unlocked) rig.audio.unlock();
    if (rig.ambience.unlocked) rig.ambience.unlock();
  });
  const { sim, input, press, subscribe } = rig;
  const { ignition } = useEngineState(sim.store);
  useEffect(() => {
    hintRouter.ignition(ignition === "running", hintGateRef.current);
  }, [ignition, driveReady, hidden, settingsOpen, hintRouter, hintState.device]);
  const markedRunningRef = useRef<string | null>(null);
  useEffect(() => {
    if (!canRecordCruiseRun(ignition, benchOf() !== null) || markedRunningRef.current === vehicle.id) return;
    markedRunningRef.current = vehicle.id;
    markDriven(vehicle.id);
  }, [ignition, vehicle.id]);
  const accent = ACCENTS.find((a) => a.id === journeyAccent)?.color || vehicle.ui.accent;
  useEffect(() => { journeyAccentRef.current = accent; }, [accent]);
  const iconBtn =
    "grid shrink-0 place-items-center";
  const quickBtn = `${iconBtn} cruise-quick-button`;
  /** A fresh start: the old attempt is cleaned up by its effect, and a new canvas gets a new context. */
  const retryLoad = () => {
    setFailure(null);
    setSlowLoad(false);
    setLoading(true);
    setOverlayOn(true);
    setLoad(loadView({ road: 0, model: 0, sound: 0 }));
    setAttempt((a) => a + 1);
  };
  const startPress = () => {
    if (sim.state.ignition === "off") {
      if (startBlocked) return;
      requestAutoFullscreen();
    }
    press();
  };

  return (
    <main onClickCapture={(e) => {
      const link = (e.target as HTMLElement).closest<HTMLAnchorElement>("a[href]");
      if (!link || failed || e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || link.target === "_blank" || driveRef.current.metres < 5000) return;
      e.preventDefault(); e.stopPropagation();
      requestLeave(() => router.push(link.getAttribute("href")!));
    }} ref={mainRef} className={`drive cruise ${hintStyles.stack}`} onContextMenu={blockTouchMenu} data-controller={controllerUsed ? "1" : undefined} data-night={nightHud ? "1" : undefined} data-idle={idle && !settingsOpen ? "1" : undefined} data-live={clusterLive ? "1" : undefined} data-hidden={hidden ? "1" : undefined} data-paused={settingsOpen ? "1" : undefined} style={accentVars(accent, "cruise") as React.CSSProperties}>
      <canvas key={attempt} ref={canvasRef} className="cruise-canvas" aria-label={`Driving the ${vehicle.name} down an endless road`} />
      <div className="cruise-vignette" aria-hidden />

      {failure && (
        <CruiseLoadFailure kind={failure} name={vehicle.name} vehicleId={vehicle.id} onRetry={retryLoad} />
      )}
      {overlayOn && !failed && (
        <CruiseLoadOverlay name={vehicle.name} share={load.share} stage={load.stage} out={!loading} slow={slowLoad} onClear={() => setOverlayOn(false)} />
      )}

      {controllerNote && <p className="cruise-controller-note" role="status">Controller connected</p>}
      <DriveHints hint={controllerNote ? null : hintForDriveMode(hintState.hint, settings.autopilot)} loaded={driveReady} paused={settingsOpen} hidden={hidden} failed={failed} device={hintState.device} tilt={settings.steering === "tilt"} />

      <header className="drive-header cruise-fade flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1 sm:gap-2">
          <Link href="/cruise" className="group mr-1 flex shrink-0 items-center gap-2 rounded-xl p-0.5 transition active:scale-95" aria-label="Back to the cruise garage" title="Cruise">
            <LogoMark className="h-9 w-9 transition group-hover:brightness-125" />
          </Link>
          <VehiclePicker
            base="/cruise"
            current={{ id: vehicle.id, name: vehicle.name, make: vehicle.ui.make, year: vehicle.ui.year, layout: vehicle.ui.layout, accent }}
            vehicles={garage}
            eyebrow={["Cruise", [vehicle.ui.year, vehicle.ui.make ?? vehicle.ui.category].filter(Boolean).join(" "), vehicle.type === "bike" ? "Beta" : ""].filter(Boolean)}
          />
        </div>
        <div className="flex items-center gap-1.5 sm:gap-2">
          <IgnitionButton store={sim.store} onPress={startPress} pending={pending} disabled={ignition === "off" && startBlocked} subscribe={subscribe} state={sim.state} compact />
        </div>
      </header>

      <div className="cruise-quick-actions" role="group" aria-label="Quick controls">
        <button type="button" className={quickBtn} onClick={cycleCamera} aria-label="Cycle camera" title="Cycle camera (C)">
          <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden>
            <path d="M7 7l1.2-2h4.2l1 1.5H17a2 2 0 012 2V17a2 2 0 01-2 2H7a2 2 0 01-2-2V8.5A1.5 1.5 0 016.5 7H7z" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" />
            <circle cx="12" cy="12.5" r="2.8" fill="none" stroke="currentColor" strokeWidth="1.7" />
          </svg>
          {cameraLabel && <span className="cruise-quick-note" aria-hidden>{cameraLabel}</span>}
        </button>
        <button type="button" className={quickBtn} onClick={recoverToRoad} aria-label="Back to road" title="Back to road (B)">
          <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden>
            <path d="M8 7 4.5 10.5 8 14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M5 10.5h7.5a4.5 4.5 0 110 9H11" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </button>
        {canFullscreen && (
          <button type="button" className={quickBtn} onClick={toggleFullscreen} aria-label={fullscreen ? "Exit fullscreen" : "Enter fullscreen"} title={fullscreen ? "Exit fullscreen" : "Enter fullscreen (F)"}>
            {fullscreen ? (
              <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden>
                <path d="M9 5v4H5M15 5v4h4M9 19v-4H5M15 19v-4h4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" className="h-5 w-5" aria-hidden>
                <path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            )}
          </button>
        )}
        <button type="button" className={`${iconBtn} cruise-menu-button`} onClick={() => { if (!settingsOpen) noteHint("pause"); setSettingsOpen((open) => !open); }} aria-haspopup="dialog" aria-expanded={settingsOpen} aria-label="Menu" title="Menu (O / Esc)">
          <svg viewBox="0 0 20 20" className="h-5 w-5" aria-hidden><path d="M3.5 6h13M3.5 10h13M3.5 14h13" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
        </button>
      </div>

      {settingsOpen && <SettingsPanel settings={settings} update={update} fps={fps} renderScale={renderScale} accent={accent} car={{ name: vehicle.name, aids: rig.carAids }} onClose={() => { pendingLeave.current = null; setLeaving(false); setSettingsOpen(false); }}
        journeyValue={`${totalKm(journey).toFixed(1)} km · ${Object.keys(journey.places).length} places`}
        journey={<JourneyPanel journey={journey} drive={driveShown} carId={vehicle.id} cars={garage} current={{
          time: clock(hourShown),
          weather: WEATHERS.find((w) => w.id === settings.weather)?.label ?? "Clear",
          trip: `${(trip.m / 1000).toFixed(1)} km`,
          pace: `${adviceShown} km/h`,
        }} onAccent={(id) => {
          const choice = ACCENTS.find((a) => a.id === id);
          if (!choice || Math.max(journey.bestFlow, driveRef.current.bestFlow) < choice.seconds) return;
          if (journeyRef.current) journeyRef.current.accent = id;
          setJourneyAccent(id); saveJourneyRef.current();
        }} />}
        driveSummary={driveShown.metres >= 5000 ? <DriveSummary drive={driveShown} onLeave={leaving ? () => {
          const leave = pendingLeave.current; pendingLeave.current = null; setLeaving(false); leave?.();
        } : undefined} /> : undefined}
        instrumentsValue={`${(trip.m / 1000).toFixed(1)} km · ${duration(trip.s)}`} hour={hourShown} weatherNow={weatherShown} road={seed} muted={muted} onMute={toggleMute}
        onNewRoad={() => requestLeave(() => {
          setSettingsOpen(false);
          setLoading(true);
          setOverlayOn(true);
          setLoad(loadView({ road: 0, model: 0, sound: 0 }));
          void forgetRoad(seed);
          saveWorld(null);
          setSeed(pickDifferentSeed(seed));
        })}
        carPicker={<CruiseCarPicker vehicles={garage} current={vehicle.id} onPick={(id) => requestLeave(() => router.push(`/cruise/${id}`))} />}
        instruments={<>
          <div className="track-lights">
            <ShiftLights state={sim.state} redlineRpm={vehicle.engine.redlineRpm} />
          </div>
          <div className="track-dials">
            <div className="track-gauge">
              <Tachometer state={sim.state} redlineRpm={vehicle.engine.redlineRpm} limiterRpm={vehicle.engine.limiterRpm} accent={accent} subscribe={subscribe} />
            </div>
            <div className="track-gauge track-boost">
              <BoostGauge state={sim.state} redlineRpm={vehicle.engine.redlineRpm} turbo={Boolean(vehicle.turbo)} accent={accent} />
            </div>
            <div className="track-gauge">
              <Speedometer state={sim.state} accent={accent} maxKmh={maxKmh} />
            </div>
          </div>
          <Odometer km={odo} tripKm={trip.m / 1000} />
          <p className="cruise-trip" title="This trip: distance, time on the move and average speed">
            <span>{(trip.m / 1000).toFixed(1)} km</span>
            <span>{duration(trip.s)}</span>
            <span>avg {trip.s > 5 ? Math.round((trip.m / trip.s) * 3.6) : 0} km/h</span>
            <span>{settings.gears === "auto" ? "Auto" : "Manual"}</span>
          </p>
          <details className="menu-more"><summary>{controllerUsed ? "Controller help" : "Key help"}</summary>
          <dl className="cruise-control-help">
            {(controllerUsed ? [
              ["RT / R2", "Throttle"],
              ["LT / L2", "Brake"],
              ["Left stick", "Steer"],
              ["A / Cross", "Shift up"],
              ["X / Square", "Shift down, and from N for reverse"],
              ["B / Circle", "Handbrake"],
              ["Y / Triangle", "Camera"],
              ["Start / Options", "Open / close menu"],
              ["Back / Select", "Back to road"],
              ["L3", "Ignition"],
              ["LB / RB", "Headlights / high beam"],
              ["D-pad", "Navigate menu"],
              ["A / B", "Activate / go back"],
            ] : [
              ["W / S", "Gas / brake"],
              ["Space", input.spaceLabel],
              ["A / D", "Steer"],
              ["B", "Back to road"],
              ["E / Q", "Shift, and Q from N for reverse"],
              ["C", "Camera"],
              ["T", "Autopilot"],
              ["L / H", "Headlights / high beam"],
              ["U", "Hide HUD"],
              ["G", "Automatic / manual gears"],
              ["I", "Ignition"],
              ["N", "Neutral"],
              ["V", "Choose car"],
              ["O / Esc", "Open / close menu"],
              ["M", "Mute"],
              ["F", "Fullscreen"],
              ["[ / ]", "Previous / next car"],
            ]).map(([k, what]) => (
              <div key={k}>
                <kbd className="keycap">{k}</kbd>
                <span>{what}</span>
              </div>
            ))}
          </dl>
          {hintState.device && <DriveHintControls status={hintState.status} onSkip={() => hintRouter.skip()} onReplay={() => hintRouter.replay(sim.state.ignition === "running", hintGateRef.current)} />}
          </details>
        </>}
      />}
      {settings.showFps && (
        <p className="cruise-fps" aria-hidden>
          {fps.now} fps
        </p>
      )}

      {ignition !== "running" && !failed && (
        <div className="drive-start cruise-start" data-ignition={ignition}>
          {!overlayOn && ignition === "off" && stalled && <p className="drive-start-warning cruise-stalled">Stalled</p>}
          <IgnitionButton store={sim.store} onPress={startPress} pending={pending} disabled={ignition === "off" && startBlocked} subscribe={subscribe} state={sim.state} />
          {!overlayOn && ignition === "off" && (stalled || hintState.hint !== "ignition") && <p className="text-xs text-zinc-300">
            {stalled ? <>
              <span className="cruise-key-hint">Knock it into neutral (N) or 1st, then start it again (I)</span>
              <span className="cruise-touch-hint">Shift to neutral or 1st, then tap Start again</span>
            </> : "Start it up and take it for a drive"}
          </p>}
        </div>
      )}

      {vehicle.type === "bike" && (
        <p className={`cruise-beta cruise-fade ${hintStyles.hintNotice}`} data-notice="beta" title="Riding, lean and the bike models are still being tuned">
          <span className="beta-tag">Beta</span> Bikes in Cruise are still being tuned
        </p>
      )}

      {settings.autopilot && ignition === "running" && (
        <p className={`cruise-pilot cruise-fade ${hintStyles.hintNotice}`} data-notice="autopilot" aria-live="polite">
          Autopilot at {setKmh} km/h <span className="cruise-key-hint">W / S to change</span><span className="cruise-touch-hint">Gas / brake pedals to change</span>
        </p>
      )}

      <div className="cruise-map-hud">
        <canvas ref={mapRef} className="cruise-map cruise-fade" aria-label="Map of the road ahead" />
        <p ref={toastRef} className="cruise-discovery cruise-fade" aria-hidden="true" />
        <span ref={announcementRef} className="sr-only" role="status" />
      </div>
      <div ref={warnRef} className="cruise-turn" data-kind="" role="status" aria-live="polite">
        <svg viewBox="0 0 24 24" aria-hidden>
          <path d="M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 010 11H11" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
        <span />
      </div>

      <aside className="cruise-journey cruise-fade" aria-label="Journey">
        <b>{clock(hourShown)}</b>
        <span>{WEATHERS.find((w) => w.id === settings.weather)?.label}</span>
        <span>{(trip.m / 1000).toFixed(1)} km</span>
        <span title="A comfortable pace for the road ahead">Easy pace · {adviceShown} km/h</span>
      </aside>
      <div className="cruise-instruments cruise-cluster">
        <span ref={flowGlowRef} className="cruise-flow-glow" aria-hidden />
        <PhoneDash state={sim.state} redlineRpm={vehicle.engine.redlineRpm} accent={accent} />
        <p ref={gripRef} className="cruise-grip" aria-live="off">
          <span>Tarmac grip ×1.00</span>
          <b />
          <span className="cruise-lights" aria-hidden>
            <i>ABS</i>
            <i>TC</i>
            <i>ESC</i>
          </span>
        </p>
      </div>
      {/* phones: left thumb steers, right thumb has the pedals with the gears above them */}
      <div className="drive-touch cruise-touch" data-tilt={settings.steering === "tilt" ? "1" : undefined}>
        <div className="cruise-steer" role="group" aria-label="Steer">
          {([-1, 1] as const).map((dir) => (
            <button
              key={dir}
              type="button"
              className="ctl"
              aria-label={dir < 0 ? "Steer left" : "Steer right"}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                steerStart.current[dir < 0 ? "left" : "right"] = e.clientY;
                steerPressure.current[dir < 0 ? "left" : "right"] = 1;
                steerHeld.current = steerHold(steerHeld.current, dir, true);
                touchSteer.current = (steerHeld.current.right ? steerPressure.current.right : 0) - (steerHeld.current.left ? steerPressure.current.left : 0);
                if (e.isTrusted) hintRouter.action("steering", hintGateRef.current, settingsRef.current.autopilot ? "autopilot" : "player");
              }}
              onPointerMove={(e) => {
                if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
                const side = dir < 0 ? "left" : "right";
                steerPressure.current[side] = steeringPressure(steerStart.current[side], e.clientY, e.currentTarget.clientHeight);
                touchSteer.current = (steerHeld.current.right ? steerPressure.current.right : 0) - (steerHeld.current.left ? steerPressure.current.left : 0);
                if (e.isTrusted) hintRouter.softSteer(steerPressure.current[side], hintGateRef.current);
              }}
              onPointerUp={(e) => {
                releaseSteer(dir);
                if (e.isTrusted) hintRouter.steerReleased(hintGateRef.current, settingsRef.current.autopilot);
              }}
              onPointerCancel={() => releaseSteer(dir)}
              onLostPointerCapture={() => releaseSteer(dir)}
            >
              <svg viewBox="0 0 16 16" className="h-7 w-7" aria-hidden>
                <path d={dir < 0 ? "M10 3L5 8l5 5" : "M6 3l5 5-5 5"} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          ))}
        </div>
        <div className="cruise-pedals">
          <ShiftButtons onUp={rig.shiftUp} onDown={rig.shiftDown} onNeutral={rig.neutral} onReverse={() => rig.sim.reverse()} subscribe={subscribe} gear={rig.gear} phoneReverse={false} />
          <div className="cruise-pedal-row" onPointerDownCapture={(e) => {
            if (e.isTrusted && (e.target as Element).closest(".drive-touch-brake, .drive-touch-gas")) hintRouter.action("pedals", hintGateRef.current, settingsRef.current.autopilot ? "autopilot" : "player");
          }}>
            <div className="drive-touch-brake">
              <BrakePad input={input} />
            </div>
            <div className="drive-touch-gas">
              <GasPedal input={input} accent={accent} />
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}

/** Dense screens keep a modest pixel budget for the road; the HUD stays at native resolution. */
/** Phone screens pack three or more pixels per point: draw at up to two so the picture stays sharp there. */
function maxPixelRatio(): number {
  return window.matchMedia("(pointer: coarse)").matches ? 2 : 1.25;
}


function CruiseCarPicker({ vehicles, current, onPick }: { vehicles: PickerVehicle[]; current: string; onPick: (id: string) => void }) {
  const [query, setQuery] = useState("");
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = vehicles.filter((v) => words.every((word) => `${v.name} ${v.make ?? ""} ${v.year ?? ""} ${v.layout}`.toLowerCase().includes(word)));
  return (
    <details className="menu-more menu-car-picker">
      <summary>Choose car</summary>
      <input type="search" aria-label="Search vehicles" placeholder="Find a machine…" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => {
        if (query && isPlainEscape(e.nativeEvent) && !e.currentTarget.ownerDocument.fullscreenElement) {
          e.preventDefault();
          setQuery("");
        } else if (e.key === "ArrowDown") {
          e.preventDefault();
          e.currentTarget.parentElement?.querySelector<HTMLButtonElement>("ul button")?.focus();
        }
      }} />
      <ul aria-label="Vehicles" onKeyDown={(e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        const buttons = Array.from(e.currentTarget.querySelectorAll("button"));
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[Math.max(0, Math.min(buttons.length - 1, index + (e.key === "ArrowDown" ? 1 : -1)))]?.focus();
      }}>
        {shown.map((v) => <li key={v.id}><button type="button" aria-current={v.id === current ? "true" : undefined} onClick={() => onPick(v.id)}>{v.name}<span>{v.id === current ? "Driving" : v.layout}</span></button></li>)}
        {!shown.length && <li className="cruise-hint">Nothing matches.</li>}
      </ul>
    </details>
  );
}
