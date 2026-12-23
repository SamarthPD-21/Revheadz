"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { versioned } from "../lib/assets/versioned";
import { MODELS } from "../lib/cruise/models";
import type { Silhouette as Kind, VehicleConfig } from "../lib/vehicles/types";
import { artLoadState, decodeArtImage, type ArtLoad } from "./CarArt";
import { LogoMark } from "./Logo";
import { Silhouette } from "./Silhouette";
import type { LoadFailure } from "./cruise/loadProgress";

/** The car being opened, for the screens shown while the drive or cruise code and assets load. */
export interface LoadingCarInfo {
  name: string;
  accent: string;
  /** The garage card picture, or null for a vehicle that has none. */
  art: string | null;
  silhouette: Kind;
  /** Year, engine and power on one short line. */
  meta: string;
}

export const LoadingCar = createContext<LoadingCarInfo | null>(null);

export function loadingCarOf(v: Pick<VehicleConfig, "id" | "name" | "ui">): LoadingCarInfo {
  return {
    name: v.name,
    accent: v.ui.accent,
    art: MODELS[v.id] ? versioned(`/vehicles/${v.id}/card.webp`) : null,
    silhouette: v.ui.silhouette,
    meta: [v.ui.year, v.ui.layout, v.ui.powerHp ? `${v.ui.powerHp} hp` : ""].filter(Boolean).join(" · "),
  };
}

/** Pictures already decoded on this page, so the art does not fade in again when the loader hands over. */
const decodedArt = new Set<string>();

/**
 * The selected car in a fixed box above the Start button. The outline stays until the picture
 * has decoded, and stays for good if the picture is missing or broken.
 */
function LoadingArt({ car }: { car: LoadingCarInfo }) {
  return (
    <div className="stage-art" aria-hidden>
      {car.art ? <LoadingArtImage key={car.art} src={car.art} kind={car.silhouette} /> : <Silhouette kind={car.silhouette} accent="#a1a1aa" className="stage-art-shape" />}
    </div>
  );
}

function LoadingArtImage({ src, kind }: { src: string; kind: Kind }) {
  const imgRef = useRef<HTMLImageElement>(null);
  const [load, setLoad] = useState<ArtLoad>(() => (decodedArt.has(src) ? { src, state: "ready" } : { src: null, state: "loading" }));
  const state = artLoadState(load, src);

  useEffect(() => {
    const img = imgRef.current;
    if (!img) return;
    let cancelled = false;
    const settle = (next: ArtLoad["state"]) => {
      if (cancelled) return;
      if (next === "ready") decodedArt.add(src);
      setLoad({ src, state: next });
    };
    const check = () => {
      void decodeArtImage(img).then((next) => {
        if (next !== "loading") settle(next);
      });
    };
    const onError = () => settle("error");
    img.addEventListener("load", check);
    img.addEventListener("error", onError);
    check();
    return () => {
      cancelled = true;
      img.removeEventListener("load", check);
      img.removeEventListener("error", onError);
    };
  }, [src]);

  return (
    <>
      <Silhouette kind={kind} accent="#a1a1aa" className={`stage-art-shape${state === "ready" ? " art-silhouette-hidden" : ""}`} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={imgRef} src={src} alt="" width={720} height={360} decoding="async" className="stage-art-image" data-art-state={state} />
    </>
  );
}

/** One line on how to start, worded for the keyboard or for touch by the stylesheet. */
function StartHint() {
  return (
    <span className="stage-hint">
      <span className="stage-hint-key">Press I or click Start when it&apos;s ready</span>
      <span className="stage-hint-touch">Tap Start when it&apos;s ready</span>
    </span>
  );
}

/**
 * Stands in for the strip while its code downloads: the same header and the start button's
 * place, so nothing jumps when the real screen arrives.
 */
export function DriveLoading() {
  const car = useContext(LoadingCar);
  return (
    <div className="drive stage-loading" role="status" style={car ? ({ "--accent": car.accent } as React.CSSProperties) : undefined}>
      {car && <LoadingArt car={car} />}
      <div className="drive-header flex items-center gap-2">
        <LogoMark className="h-9 w-9 shrink-0" />
        <span className="ml-1 truncate font-semibold text-zinc-100">{car?.name}</span>
        <span className="stage-loading-dot ml-auto" />
        <span className="stage-loading-dot" />
      </div>
      <div className="drive-start">
        <span className="stage-loading-ignition" />
        <span className="text-xs text-zinc-400">Getting the {car ? car.name : "car"} out</span>
        {car?.meta && <span className="stage-meta">{car.meta}</span>}
        <StartHint />
      </div>
    </div>
  );
}

/** Stands in for the road while the 3D code downloads: the start of the cruise loading screen. */
export function CruiseLoading() {
  const car = useContext(LoadingCar);
  return (
    <div className="drive cruise" style={car ? ({ "--accent": car.accent } as React.CSSProperties) : undefined}>
      <CruiseLoadOverlay name={car?.name} share={0} stage="Getting the 3D road ready" />
      <div className="drive-start cruise-start" aria-hidden>
        <span className="stage-loading-ignition" />
      </div>
    </div>
  );
}

export function CruiseLoadOverlay({ name, share, stage, out, slow, onClear }: {
  name?: string;
  share: number;
  stage: string;
  out?: boolean;
  /** Nothing has moved for a while, but the work is still going. */
  slow?: boolean;
  onClear?: () => void;
}) {
  const car = useContext(LoadingCar);
  return (
    <div className="cruise-overlay cruise-load" data-out={out ? "1" : undefined} onAnimationEnd={out ? onClear : undefined}>
      {car && <LoadingArt car={car} />}
      <div className="cruise-load-content">
        <p className="cruise-load-car">{name ?? car?.name}</p>
        {car?.meta && <p className="stage-meta">{car.meta}</p>}
        <div className="cruise-load-bar" role="progressbar" aria-label="Loading the road, the car and its sounds" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}>
          <span style={{ transform: `scaleX(${share})` }} />
        </div>
        <p className="cruise-loading" role="status">
          {stage}
          {slow && !out && <span className="mt-1 block">Still working. Some devices take longer here.</span>}
        </p>
        <StartHint />
      </div>
    </div>
  );
}

export const CRUISE_FAILURE_TEXT: Record<LoadFailure, string> = {
  unsupported: "This browser can't draw the 3D road (WebGL is off or unavailable).",
  lost: "The graphics driver reset while the road was being prepared.",
  rejected: "Something went wrong while preparing the road.",
  stalled: "Preparing the road stopped making progress.",
};

/** Shown instead of a start that was given up: try again, pick another car, or take this one to the Playground. */
export function CruiseLoadFailure({ kind, name, vehicleId, onRetry }: {
  kind: LoadFailure;
  name: string;
  vehicleId: string;
  onRetry: () => void;
}) {
  const retryRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { retryRef.current?.focus(); }, [kind]);
  return (
    <div className="cruise-overlay" role="alertdialog" aria-modal="true" aria-labelledby="cruise-failure-title" aria-describedby="cruise-failure-text" data-failure={kind}>
      <h2 id="cruise-failure-title" className="text-base font-semibold text-zinc-100">The {name} couldn&apos;t start</h2>
      <p id="cruise-failure-text" className="mt-1 max-w-sm text-sm text-zinc-300">{CRUISE_FAILURE_TEXT[kind]}</p>
      <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
        <button ref={retryRef} type="button" className="chip" onClick={onRetry}>Retry</button>
        <Link href="/cruise" className="chip">Choose another car</Link>
        <Link href={`/drive/${vehicleId}`} className="chip">Playground</Link>
      </div>
    </div>
  );
}
