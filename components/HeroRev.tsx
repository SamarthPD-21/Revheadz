"use client";

import Link from "next/link";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { trackEvent } from "../lib/analytics";
import { BLIP, blipRpm, playPreview, stopPreview, type PreviewState } from "../lib/audio/preview";
import type { GarageVehicle } from "./GarageGrid";
import { createHeroSelection, decodeHeroArtwork, type HeroSelection } from "./heroSelection";
import { Silhouette } from "./Silhouette";

/** The tach's sweep: 240 degrees, starting bottom-left. */
const SWEEP = 240;
const START = -120;

/** Highest mark on the tach: the next whole thousand above the redline. */
export function tachMax(redlineRpm: number): number {
  return Math.max(1000, Math.ceil((redlineRpm + 500) / 1000) * 1000);
}

/** Where an rpm sits on the bar, from 0 at rest to 1 at the end of the scale. */
export function tachFill(rpm: number, max: number): number {
  if (!Number.isFinite(rpm) || !Number.isFinite(max) || max <= 0) return 0;
  return Math.min(1, Math.max(0, rpm / max));
}

/** Where the red zone begins, as a fraction of the bar's width. */
export function redlineStart(redlineRpm: number, max: number): number {
  return tachFill(redlineRpm, max);
}

/** Everything the two tachometers draw for one rpm. */
export interface RpmReading {
  /** The needle's rotation, in degrees. */
  angle: number;
  /** The mobile bar's scale, 0 to 1. */
  fill: number;
  /** The desktop dial's readout, on its 50 rpm graduations. */
  dial: string;
  /** The mobile readout, at the engine's true rpm. */
  mobile: string;
}

/** Turns an rpm into the needle angle, the bar fill and both readouts. */
export function rpmReading(rpm: number, max: number): RpmReading {
  const safe = Number.isFinite(rpm) ? rpm : 0;
  return {
    angle: START + (Math.min(safe, max) / max) * SWEEP,
    fill: tachFill(safe, max),
    dial: (Math.round(safe / 50) * 50).toLocaleString("en-US"),
    mobile: Math.round(safe).toLocaleString("en-US"),
  };
}

type HeroCar = GarageVehicle & { card: string; preview: NonNullable<GarageVehicle["preview"]>; driveHref: string };

/**
 * The front page's opening: one car, big, with a rev counter under it. "Rev it" plays the car's
 * real recording and the needle follows the sound; the strip below swaps the car.
 */
export function HeroRev({ cars }: { cars: HeroCar[] }) {
  const [requested, setRequested] = useState(0);
  const [status, setStatus] = useState<PreviewState["status"]>("ready");
  const previewOwner = useRef(null);
  const [display, setDisplay] = useState<HeroSelection & { reveal: boolean }>(() => ({
    index: 0,
    src: cars[0].card,
    reveal: false,
  }));
  const selection = useRef<ReturnType<typeof createHeroSelection> | null>(null);
  const needle = useRef<SVGGElement>(null);
  const readout = useRef<HTMLSpanElement>(null);
  const barFill = useRef<HTMLSpanElement>(null);
  const barReadout = useRef<HTMLSpanElement>(null);
  const frame = useRef(0);
  const car = cars[display.index];
  const pending = requested !== display.index;
  const max = tachMax(car.redlineRpm);
  const redPct = Number((redlineStart(car.redlineRpm, max) * 100).toFixed(2));

  const show = (rpm: number) => {
    const { angle, fill, dial, mobile } = rpmReading(rpm, max);
    needle.current?.setAttribute("transform", `rotate(${angle.toFixed(2)} 100 100)`);
    if (readout.current) readout.current.textContent = dial;
    if (barReadout.current) barReadout.current.textContent = mobile;
    if (barFill.current) barFill.current.style.transform = `scaleX(${fill.toFixed(4)})`;
  };

  useLayoutEffect(() => {
    show(car.preview.idleRpm);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [car]);
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      stopPreview(previewOwner, false);
    },
    [],
  );
  const resumeSelection = useEffectEvent((controller: ReturnType<typeof createHeroSelection>) => {
    void controller.request(requested);
  });
  useLayoutEffect(() => {
    const controller = createHeroSelection(cars.map((car) => car.card), decodeHeroArtwork, (next) => {
      setDisplay((current) => current.index === next.index && current.src === next.src
        ? current
        : { ...next, reveal: true });
    });
    selection.current = controller;
    resumeSelection(controller);
    return () => {
      controller.dispose();
      selection.current = null;
    };
  }, [cars]);

  const rev = () => {
    if (pending) return;
    const started = playPreview(previewOwner, car.id, car.base, car.preview, (state) => {
      cancelAnimationFrame(frame.current);
      setStatus(state.status);
      if (state.status !== "playing") {
        show(car.preview.idleRpm);
        return;
      }
      const tick = () => {
        const elapsed = (performance.now() - state.at) / 1000;
        show(blipRpm(elapsed, car.preview));
        if (elapsed < BLIP.end) frame.current = requestAnimationFrame(tick);
      };
      tick();
    });
    if (started) trackEvent("sound_preview", { vehicle: car.id, via: "hero" });
  };

  const pick = (n: number) => {
    stopPreview(previewOwner);
    setStatus("ready");
    setRequested(n);
    void selection.current?.request(n);
    selection.current?.warm(n);
  };

  const ticks = Array.from({ length: max / 1000 + 1 }, (_, k) => k);
  const redFrom = START + (car.redlineRpm / max) * SWEEP;

  return (
    <div className="hero-rev">
      <style>{`
        .hero-stage .hero-car { animation: none; }
        @media (prefers-reduced-motion: no-preference) {
          .hero-stage[data-reveal="true"] .hero-car { animation: hero-selection-in 180ms ease-out; }
          @keyframes hero-selection-in { from { opacity: 0.7; transform: translateX(0.5%); } }
        }
      `}</style>
      <div className="hero-stage" data-reveal={display.reveal} aria-busy={pending}>
        {display.src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={car.id} src={display.src} alt={car.name} className="hero-car" width={720} height={360}
            onError={() => setDisplay((current) => current === display ? { ...current, src: null, reveal: true } : current)} />
        ) : (
          <Silhouette key={car.id} kind={car.silhouette} accent={car.accent} className="hero-car hero-silhouette" />
        )}
      </div>

      <div className="hero-mobile-tach">
        <div className="hero-mobile-tach-head">
          <p className="hero-mobile-tach-rpm">
            <span ref={barReadout}>{rpmReading(car.preview.idleRpm, max).mobile}</span> rpm
          </p>
          <p className="hero-mobile-tach-spec">
            {car.displacement} · {car.layout} · {car.powerHp.toLocaleString("en-US")} hp
          </p>
        </div>
        <div className="hero-mobile-tach-track" aria-hidden>
          <span className="hero-mobile-tach-fill" ref={barFill} />
          <span className="hero-mobile-tach-zone" style={{ left: `${redPct}%` }} />
          <span className="hero-mobile-tach-mark" style={{ left: `${redPct}%` }} />
        </div>
      </div>

      <div className="hero-meta">
        <div>
          <h2 className="hero-name">{car.name}</h2>
          <p className="hero-spec">
            {car.engineType}, {car.powerHp.toLocaleString("en-US")} hp, redline {car.redlineRpm.toLocaleString("en-US")}
          </p>
        </div>
        <div className="hero-controls">
          <div className="hero-dash">
            <svg viewBox="0 0 200 150" className="hero-tach" aria-hidden>
              <path d={arc(START, redFrom)} className="hero-tach-track" />
              <path d={arc(redFrom, START + SWEEP)} className="hero-tach-red" />
              {ticks.map((k) => {
                const a = ((START + (k / (max / 1000)) * SWEEP) * Math.PI) / 180;
                const [x, y] = [100 + 64 * Math.sin(a), 100 - 64 * Math.cos(a)];
                return (
                  <text key={k} x={x} y={y + 5} className="hero-tach-num">
                    {k}
                  </text>
                );
              })}
              <g ref={needle}>
                <line x1="100" y1="112" x2="100" y2="22" className="hero-tach-needle" />
              </g>
              <circle cx="100" cy="100" r="5" className="hero-tach-hub" />
            </svg>
            <p className="hero-rpm">
              <span ref={readout}>{car.preview.idleRpm.toLocaleString("en-US")}</span> rpm
            </p>
          </div>
          <div className="hero-actions">
            <button type="button" className="hero-rev-btn" onClick={rev} disabled={pending} aria-pressed={status === "loading" || status === "playing"}
              aria-label={status === "loading" ? "Cancel loading preview" : undefined}>
              {status === "loading" ? "Loading…" : status === "playing" ? "Stop" : status === "retry" ? "Retry" : "Rev it"}
            </button>
            <Link href={car.driveHref} className="hero-drive" onClick={() => {
              stopPreview(previewOwner);
              trackEvent("vehicle_picked", { vehicle: car.id, via: "hero" });
            }}>
              Cruise this car
            </Link>
          </div>
        </div>
      </div>

      <ul className="hero-rail no-scrollbar" aria-label="Choose a car">
        {cars.map((c, n) => (
          <li key={c.id}>
            <button type="button" onClick={() => pick(n)} onFocus={() => selection.current?.warm(n)}
              onPointerEnter={(event) => { if (event.pointerType !== "touch") selection.current?.warm(n); }}
              aria-pressed={n === display.index} aria-label={c.name} title={c.name}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={c.card} alt="" loading="lazy" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** An arc of the tach's ring between two angles (degrees, 0 = straight up). */
function arc(from: number, to: number): string {
  const p = (a: number) => {
    const r = (a * Math.PI) / 180;
    return `${(100 + 84 * Math.sin(r)).toFixed(2)} ${(100 - 84 * Math.cos(r)).toFixed(2)}`;
  };
  return `M ${p(from)} A 84 84 0 ${to - from > 180 ? 1 : 0} 1 ${p(to)}`;
}
