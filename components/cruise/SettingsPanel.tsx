"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { CAMERA_MODES } from "./scene";
import { CAMERA_LABEL } from "./cameraMode";
import type { Aids } from "../../lib/cruise/handling";
import { PRESETS, presetOf, presetPatch, type Settings } from "./settings";
import { askTiltPermission } from "./tiltSteer";

interface Props {
  settings: Settings;
  update: (patch: Partial<Settings>) => void;
  /** Frames drawn a second now, the screen's refresh rate, and the resolution being drawn (share of full). */
  fps: { now: number; screen: number };
  renderScale: number;
  accent: string;
  /** The car being driven, and the aids it left the factory with. */
  car: { name: string; aids: Aids };
  onClose: () => void;
  carPicker: ReactNode;
  instruments: ReactNode;
  journey?: ReactNode;
  journeyValue?: string;
  driveSummary?: ReactNode;
  instrumentsValue?: string;
  hour: number;
  weatherNow: string;
  road: number;
  muted: boolean;
  onMute: () => void;
  onNewRoad: () => void;
}

const aidNames = (a: Aids) => [a.abs && "ABS", a.tc && "TC", a.esc && "ESC"].filter(Boolean).join(", ") || "none";
const AIDS: { id: keyof Aids; label: string; title: string }[] = [
  { id: "abs", label: "ABS", title: "Anti-lock brakes: the wheels keep turning under hard braking" },
  { id: "tc", label: "Traction control", title: "Trims the power when the driven wheels start to spin" },
  { id: "esc", label: "Stability control", title: "Brakes and cuts power to catch a slide" },
];

const FRAME_RATES: { id: Settings["fps"]; label: string }[] = [
  { id: "60", label: "60" },
  { id: "90", label: "90" },
  { id: "120", label: "120" },
  { id: "max", label: "Max" },
];
const SCALES: { id: Settings["scale"]; label: string; title: string }[] = [
  { id: "auto", label: "Auto", title: "Sharpens or softens on its own to hold the frame rate" },
  { id: "50", label: "50%", title: "Half resolution: fastest" },
  { id: "75", label: "75%", title: "Three-quarter resolution" },
  { id: "100", label: "100%", title: "Full resolution" },
  { id: "150", label: "150%", title: "Drawn larger and scaled down: the smoothest edges, the most work" },
];
const DISTANCES: { id: Settings["distance"]; label: string; title: string }[] = [
  { id: "near", label: "Near", title: "About 500 m of detail, the horizon at 2 km" },
  { id: "medium", label: "Medium", title: "About 650 m of detail, the horizon at 3 km" },
  { id: "far", label: "Far", title: "About 800 m of detail, the horizon at 4 km" },
  { id: "extreme", label: "Extreme", title: "About 1.1 km of detail, the horizon at 5.5 km" },
];
const LEVELS = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
] as const;
const SHADOWS: { id: Settings["shadows"]; label: string }[] = [
  { id: "off", label: "Off" },
  { id: "on", label: "On" },
  { id: "high", label: "High" },
];

const SURFACE_DETAIL: { id: Settings["surfaceDetail"]; label: string; title: string }[] = [
  { id: "auto", label: "Auto", title: "Grit, rock relief and worn surfaces, to suit the graphics quality" },
  { id: "off", label: "Off", title: "Plain surface lighting" },
];

const PLANAR_REFLECTIONS: { id: Settings["planarReflections"]; label: string; title: string }[] = [
  { id: "auto", label: "Auto", title: "Mirrored scenery in water on High and Ultra, and on wet roads on Ultra" },
  { id: "off", label: "Off", title: "Sky reflections only" },
];

const COLOR_GRADE: { id: Settings["colorGrade"]; label: string; title: string }[] = [
  { id: "auto", label: "Auto", title: "Colour that follows the time of day and weather" },
  { id: "off", label: "Off", title: "Ungraded colour" },
];

const VOLUMETRICS: { id: Settings["volumetrics"]; label: string; title: string }[] = [
  { id: "auto", label: "Auto", title: "Sun shafts and headlight beams in damp air, at High and Ultra graphics quality" },
  { id: "off", label: "Off", title: "Haze and fog only" },
];

export function isPlainEscape(e: KeyboardEvent): boolean {
  return e.key === "Escape" && !e.defaultPrevented && !e.repeat && !e.isComposing &&
    !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;
}

export function handlePauseEscape(e: KeyboardEvent, sheet: HTMLDialogElement): void {
  if (e.defaultPrevented || sheet.ownerDocument.fullscreenElement) return;
  if (!isPlainEscape(e)) {
    e.preventDefault();
    return;
  }
  const target = e.target as Element | null;
  const section = target?.closest<HTMLDetailsElement>("details[open]");
  if (section && sheet.contains(section)) {
    e.preventDefault();
    section.open = false;
    section.querySelector<HTMLElement>(":scope > summary")?.focus();
  }
}

export function SettingsPanel({ settings: s, update, fps, renderScale, accent, car, onClose, carPicker, instruments, journey, journeyValue = "Your road journal", driveSummary, instrumentsValue = "Gauges & trip", hour, weatherNow, road, muted, onMute, onNewRoad }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [tiltRefused, setTiltRefused] = useState(false);
  const preset = presetOf(s);
  useEffect(() => {
    const sheet = dialog.current!;
    const previous = document.activeElement instanceof HTMLElement && document.activeElement !== document.body && !sheet.contains(document.activeElement)
      ? document.activeElement
      : document.querySelector<HTMLButtonElement>(".cruise-quick-actions .cruise-menu-button");
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    sheet.showModal();
    sheet.querySelector<HTMLButtonElement>(".menu-resume")?.focus();
    return () => {
      sheet.close();
      document.body.style.overflow = overflow;
      requestAnimationFrame(() => previous?.focus());
    };
  }, []);
  return (
    <dialog ref={dialog} className="cruise-menu" aria-modal="true" aria-labelledby="cruise-menu-title" onCancel={(e) => {
      e.preventDefault();
      if (!e.currentTarget.ownerDocument.fullscreenElement) onClose();
    }} onKeyDown={(e) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        handlePauseEscape(e.nativeEvent, e.currentTarget);
        return;
      }
      if (e.key === "Tab") {
        const stops = [...e.currentTarget.querySelectorAll<HTMLElement>("button, input, select, summary, [tabindex]:not([tabindex='-1'])")].filter((el) => !el.matches(":disabled") && el.offsetParent !== null);
        const edge = e.shiftKey ? stops[0] : stops[stops.length - 1];
        if (edge && document.activeElement === edge) {
          e.preventDefault();
          (e.shiftKey ? stops[stops.length - 1] : stops[0]).focus();
        }
      }
      if (e.code === "KeyO" && !(e.target instanceof HTMLInputElement && e.target.type !== "range")) {
        e.preventDefault();
        onClose();
      }
    }} onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="menu-sheet">
        <header className="menu-heading"><div><small>CRUISE / PAUSED</small><h2 id="cruise-menu-title">Take a moment.</h2></div><button type="button" className="cruise-menu-button" aria-label="Resume drive" title="Resume drive (Esc / O)" onClick={onClose}><svg viewBox="0 0 20 20" width="20" height="20" aria-hidden><path d="M3.5 6h13M3.5 10h13M3.5 14h13" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg></button></header>
        <button type="button" className="menu-resume" onClick={onClose}>Resume drive <span aria-hidden>↗</span></button>
        <div className="menu-scroll">
        {driveSummary}
        <div className="menu-tiles">
          <MenuSection label="Journey" value={journeyValue}>{journey ?? <p className="cruise-hint">Your journey begins on the road.</p>}</MenuSection>
          <MenuSection label="Car" value={car.name}>
            {carPicker}
            <Row label="Headlights" hint="L · LB" keyboardHint touchHint="Headlight controls below" />
            <Segmented label="Headlights" options={[{ id: "auto", label: "Auto" }, { id: "on", label: "On" }, { id: "off", label: "Off" }]} value={s.headlights} onPick={(headlights) => update({ headlights })} />
            <Segmented label="Beam" options={[{ id: "low", label: "Low" }, { id: "high", label: "High" }]} value={s.beam} onPick={(beam) => update({ beam, headlights: "on" })} />
          <Row label="Gearbox" hint="G" keyboardHint touchHint="Gearbox options below" />
          <Segmented
            label="Gearbox"
            options={[
              { id: "manual", label: "Manual", title: "You shift, with E and Q" },
              { id: "auto", label: "Automatic", title: "The car shifts for you" },
            ]}
            value={s.gears}
            onPick={(gears) => update({ gears })}
          />
          <div className="cruise-touch-only">
            <Row label="Steering" hint={tiltRefused ? "Motion access was refused" : ""} />
            <Segmented
              label="Steering"
              options={[
                { id: "buttons", label: "Buttons", title: "The left and right pads" },
                { id: "tilt", label: "Tilt", title: "Turn the phone like a steering wheel" },
              ]}
              value={s.steering}
              onPick={async (steering) => {
                if (steering === "tilt" && !(await askTiltPermission())) return setTiltRefused(true);
                setTiltRefused(false);
                update({ steering });
              }}
            />
          </div>
          <details className="menu-more"><summary>More driving options</summary>
          <Toggle label="Controller rumble" on={s.controllerRumble} onToggle={() => update({ controllerRumble: !s.controllerRumble })} />
          <Toggle label="Autopilot" on={s.autopilot} onToggle={() => update({ autopilot: !s.autopilot })} />
          <Row label="Driver aids" hint={`${car.name}: ${aidNames(car.aids)}`} />
          <Segmented
            label="Driver aids"
            options={[
              { id: "built", label: "As built", title: `What the ${car.name} came with: ${aidNames(car.aids)}` },
              { id: "custom", label: "Custom", title: "Pick each one yourself" },
            ]}
            value={s.aidsAsBuilt ? "built" : "custom"}
            onPick={(v) => update({ aidsAsBuilt: v === "built" })}
          />
          {AIDS.map((a) => {
            const on = s.aidsAsBuilt ? car.aids[a.id] : s.aids[a.id];
            return (
              <div key={a.id} className="cruise-row" title={a.title}>
                <span className="cruise-label">{a.label}</span>
                <button
                  type="button"
                  className="track-toggle"
                  aria-label={a.label}
                  aria-pressed={on}
                  disabled={s.aidsAsBuilt}
                  onClick={() => update({ aids: { ...s.aids, [a.id]: !s.aids[a.id] } })}
                >
                  {on ? "On" : "Off"}
                </button>
              </div>
            );
          })}
          </details>
          <Row label={`Road #${road}`} />
          <div className="menu-actions"><button type="button" className="chip" onClick={onNewRoad}>New road</button></div>
          </MenuSection>
          <MenuSection label="Time & weather" value={`${String(Math.floor(hour)).padStart(2, "0")}:${String(Math.floor((hour % 1) * 60)).padStart(2, "0")} · ${s.weather === "changing" ? `Changing · ${s.season === "winter" ? weatherNow.replace("rain", "snow") : weatherNow}` : s.weather === "rain" && (s.seasonCycle ? weatherNow.includes("snow") : s.season === "winter") ? "snow" : s.weather} · ${s.season}`}>
            <Row label="Time of day" />
            <Segmented label="Time of day" options={MOMENTS} value={MOMENTS.find((m) => Math.abs(Number(m.id) - hour) < 0.12)?.id ?? ""} onPick={(v) => update({ hour: Number(v) })} />
            <Toggle label="Let time pass" on={s.cycle} onToggle={() => update({ cycle: !s.cycle, hour })} />
            <Row label="Weather" /><Segmented label="Weather" options={s.season === "winter" ? WEATHERS.map((w) => w.id === "rain" ? { ...w, label: "Snow" } : w) : WEATHERS} value={s.weather} onPick={(weather) => update({ weather })} />
            <Row label="Season" />
            <Segmented label="Season" options={SEASONS} value={s.season} onPick={(season) => update({ season })} />
            <Toggle label="Let seasons pass · 30 min each" on={s.seasonCycle} onToggle={() => update({ seasonCycle: !s.seasonCycle })} />
          </MenuSection>
          <MenuSection label="Camera" value={CAMERA_LABEL[s.camera]}>
            <Segmented label="Camera" options={CAMERA_MODES.map((id) => ({ id, label: CAMERA_LABEL[id] }))} value={s.camera} onPick={(camera) => update({ camera })} />
            <details className="menu-more"><summary>More camera options</summary>
          <Toggle label="Camera shake" on={s.shake} onToggle={() => update({ shake: !s.shake })} />
          <Row label="Motion blur" hint="High and Ultra" />
          <Segmented label="Motion blur" options={[{ id: "auto" as const, label: "Auto" }, { id: "off" as const, label: "Off" }]} value={s.motionBlur} onPick={(motionBlur) => update({ motionBlur })} />
          <Row label="Field of view" hint={`${s.fov}°`} />
          <input type="range" min={45} max={85} step={1} value={s.fov} aria-label="Field of view" style={{ accentColor: accent }} onChange={(e) => update({ fov: Number(e.target.value) })} />
            </details>
          </MenuSection>
          <MenuSection label="Sound" value={muted ? "Muted" : `Engine ${Math.round(s.engineVolume * 100)}% · World ${Math.round(s.worldVolume * 100)}%`}>
            <Toggle label="Mute" on={muted} onToggle={onMute} />
          <Row label="Engine" hint={`${Math.round(s.engineVolume * 100)}%`} />
          <input type="range" min={0} max={1} step={0.05} value={s.engineVolume} aria-label="Engine volume" style={{ accentColor: accent }} onChange={(e) => update({ engineVolume: Number(e.target.value) })} />
          <Row label="Wind and rain" hint={`${Math.round(s.worldVolume * 100)}%`} />
          <input type="range" min={0} max={1} step={0.05} value={s.worldVolume} aria-label="Wind and rain volume" style={{ accentColor: accent }} onChange={(e) => update({ worldVolume: Number(e.target.value) })} />
          </MenuSection>
          <MenuSection label="Graphics" value={PRESETS.find((p) => p.id === preset)?.label ?? "Custom"}><Row label="Graphics quality" hint={preset ? undefined : "Custom"} />
            <Segmented label="Quality preset" options={PRESETS} value={preset ?? ""} onPick={(id) => update(presetPatch(id))} />
            <details className="menu-more"><summary>More graphics options</summary>
          <Row label="Resolution limit" hint={`drawing at ${Math.round(renderScale * 100)}%`} />
          <Segmented label="Resolution" options={SCALES} value={s.scale} onPick={(scale) => update({ scale, ...(scale === "auto" ? { adaptiveResolution: true } : {}) })} />
          <Toggle label="Adaptive resolution" on={s.adaptiveResolution} onToggle={() => update({ adaptiveResolution: !s.adaptiveResolution })} />
          <Row label="Frame rate" hint={`${fps.now} fps on a ${fps.screen} Hz screen`} />
          <Segmented
            label="Frame rate"
            options={FRAME_RATES.map((f) => ({ ...f, title: f.id === "max" ? "As fast as your screen refreshes" : `Aim for ${f.label} frames a second` }))}
            value={s.fps}
            onPick={(fpsId) => update({ fps: fpsId })}
          />
          <Toggle label="Show frame rate" on={s.showFps} onToggle={() => update({ showFps: !s.showFps })} />
          <Row label="Render distance" />
          <Segmented label="Render distance" options={DISTANCES} value={s.distance} onPick={(distance) => update({ distance })} />
          <Row label="Trees and grass" />
          <Segmented label="Trees and grass" options={LEVELS.map((l) => ({ ...l, title: `${l.label} density` }))} value={s.vegetation} onPick={(vegetation) => update({ vegetation })} />
          <Row label="Shadows" />
          <Segmented label="Shadows" options={SHADOWS.map((o) => ({ ...o, title: o.id === "high" ? "A finer shadow map: crisper edges" : o.label }))} value={s.shadows} onPick={(shadows) => update({ shadows })} />
          <Row label="Surface detail" />
          <Segmented label="Surface detail" options={SURFACE_DETAIL} value={s.surfaceDetail} onPick={(surfaceDetail) => update({ surfaceDetail })} />
          <Row label="Planar reflections" />
          <Segmented label="Planar reflections" options={PLANAR_REFLECTIONS} value={s.planarReflections} onPick={(planarReflections) => update({ planarReflections })} />
          <Row label="Volumetric lighting" />
          <Segmented label="Volumetric lighting" options={VOLUMETRICS} value={s.volumetrics} onPick={(volumetrics) => update({ volumetrics })} />
          <Row label="Tone mapping" />
          <Segmented label="Tone mapping" options={[{ id: "neutral", label: "Neutral" }, { id: "aces", label: "ACES Filmic" }]} value={s.toneMapping} onPick={(toneMapping) => update({ toneMapping })} />
          <Row label="Color grade" />
          <Segmented label="Color grade" options={COLOR_GRADE} value={s.colorGrade} onPick={(colorGrade) => update({ colorGrade })} />
          <div className="cruise-row cruise-toggles">
            <Toggle label="Glow (bloom)" on={s.bloom} onToggle={() => update({ bloom: !s.bloom })} />
            <Toggle label="Clouds" on={s.clouds} onToggle={() => update({ clouds: !s.clouds })} />
          </div>
            </details>
          </MenuSection>
          <MenuSection label="Instruments" value={instrumentsValue} lazy>{instruments}</MenuSection>
        </div>
          <div className="menu-footer"><span>Changes saved as you go</span></div>
        </div>
      </div>
    </dialog>
  );
}

const SEASONS = [{ id: "spring", label: "Spring" }, { id: "summer", label: "Summer" }, { id: "autumn", label: "Autumn" }, { id: "winter", label: "Winter" }] as const;
const MOMENTS = [{ id: "6.5", label: "Sunrise" }, { id: "12.5", label: "Day" }, { id: "18.95", label: "Golden" }, { id: "19.75", label: "Dusk" }, { id: "23", label: "Night" }];
const WEATHERS = [{ id: "changing", label: "Changing" }, { id: "clear", label: "Clear" }, { id: "haze", label: "Haze" }, { id: "fog", label: "Fog" }, { id: "rain", label: "Rain" }] as const;


function MenuSection({ label, value, children, lazy = false }: { label: string; value: string; children: ReactNode; lazy?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="menu-section" name="cruise-tile" onToggle={(e) => {
      const tile = e.currentTarget;
      setOpen(tile.open);
      if (tile.open) tile.parentElement?.querySelectorAll<HTMLDetailsElement>("details.menu-section").forEach((other) => { if (other !== tile) other.open = false; });
    }}>
      <summary><span>{label}</span><span>{value}</span></summary>
      <div className="menu-content">{!lazy || open ? children : null}</div>
    </details>
  );
}

function Row({ label, hint, keyboardHint = false, touchHint }: { label: string; hint?: string; keyboardHint?: boolean; touchHint?: string }) {
  return (
    <div className="cruise-row">
      <span className="cruise-label">{label}</span>
      {hint ? <span className={`cruise-hint${keyboardHint ? " cruise-key-hint" : ""}`}>{hint}</span> : null}
      {touchHint ? <span className="cruise-hint cruise-touch-hint">{touchHint}</span> : null}
    </div>
  );
}

function Segmented<T extends string>({ label, options, value, onPick }: { label: string; options: readonly { id: T; label: string; title?: string }[]; value: T | ""; onPick: (v: T) => void }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={value === o.id} onClick={() => onPick(o.id)} title={o.title}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Toggle({ label, on, onToggle }: { label: string; on: boolean; onToggle: () => void }) {
  return (
    <button type="button" className="track-toggle" aria-pressed={on} onClick={onToggle}>
      {label}
    </button>
  );
}
