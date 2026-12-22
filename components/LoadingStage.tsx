"use client";

import { createContext, useContext, useEffect, useRef } from "react";
import Link from "next/link";
import { LogoMark } from "./Logo";
import type { LoadFailure } from "./cruise/loadProgress";

/** The car being opened, for the screen shown while the drive or cruise code downloads. */
export const LoadingCar = createContext<{ name: string; accent: string } | null>(null);

/**
 * Stands in for the strip while its code downloads: the same header and the start button's
 * place, so nothing jumps when the real screen arrives.
 */
export function DriveLoading() {
  const car = useContext(LoadingCar);
  return (
    <div className="drive stage-loading" role="status" style={car ? ({ "--accent": car.accent } as React.CSSProperties) : undefined}>
      <div className="drive-header flex items-center gap-2">
        <LogoMark className="h-9 w-9 shrink-0" />
        <span className="ml-1 truncate font-semibold text-zinc-100">{car?.name}</span>
        <span className="stage-loading-dot ml-auto" />
        <span className="stage-loading-dot" />
      </div>
      <div className="drive-start">
        <span className="stage-loading-ignition" />
        <span className="text-xs text-zinc-400">Getting the {car ? car.name : "car"} out</span>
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
  return (
    <div className="cruise-overlay cruise-load" data-out={out ? "1" : undefined} onAnimationEnd={out ? onClear : undefined}>
      <div className="cruise-load-content">
        <p className="cruise-load-car">{name}</p>
        <div className="cruise-load-bar" role="progressbar" aria-label="Loading the road, the car and its sounds" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}>
          <span style={{ transform: `scaleX(${share})` }} />
        </div>
        <p className="cruise-loading" role="status">
          {stage}
          {slow && !out && <span className="mt-1 block">Still working. Some devices take longer here.</span>}
        </p>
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
