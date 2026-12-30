"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { versioned } from "../lib/assets/versioned";
import { MODELS } from "../lib/cruise/models";
import type { Silhouette as Kind, VehicleConfig } from "../lib/vehicles/types";
import { VehicleArtImage } from "./CarArt";
import { Silhouette } from "./Silhouette";
import { CruiseBack } from "./cruise/CruiseBack";
import { loadView, type LoadFailure, type LoadView } from "./cruise/loadProgress";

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

function LoadingArt({ car }: { car: LoadingCarInfo }) {
  // Formula cards face left. The other cards face right, opposite the original outlines.
  return (
    <div className="stage-road" data-facing={car.silhouette === "formula" ? "left" : "right"} aria-hidden>
      <div className="stage-lanes">
        <div className="stage-horizon" />
        <div className="stage-verge" />
        <div className="stage-asphalt" />
      </div>
      <div className="stage-art">
        {car.art ? (
          <>
            <VehicleArtImage src={car.art} kind={car.silhouette} loading="eager" imageClassName="stage-art-image" silhouetteClassName="stage-art-shape" />
            <span className="stage-lamp" style={{ maskImage: `url("${car.art}")` }} />
          </>
        ) : (
          <Silhouette kind={car.silhouette} accent="#a1a1aa" className="stage-art-shape" />
        )}
      </div>
    </div>
  );
}

function LoadingScene({ name, stage, share, slow }: { name?: string; stage: string; share?: number; slow?: boolean }) {
  const car = useContext(LoadingCar);
  const percent = share === undefined ? undefined : Math.round(share * 100);
  return (
    <div className="stage-scene" style={car ? ({ "--accent": car.accent } as React.CSSProperties) : undefined}>
      {car && <LoadingArt car={car} />}
      <div className="stage-info">
        <p className="stage-name">{name ?? car?.name}</p>
        {car?.meta && <p className="stage-meta">{car.meta}</p>}
        <div className="stage-readout">
          <p className="stage-status" role="status">
            {stage}
            {slow && <span className="stage-slow">Still working. Some devices take longer here.</span>}
          </p>
          {share !== undefined && (
            <>
              <span className="stage-percent" aria-hidden>{percent}%</span>
              <div className="stage-meter" role="progressbar" aria-label="Loading the road, the car and its sounds" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
                <span style={{ transform: `scaleX(${share})` }} />
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export function DriveLoading() {
  return (
    <div className="drive">
      <LoadingScene stage="Loading the Playground" />
    </div>
  );
}

type CruiseLoadPhase = "loading" | "leaving" | "ready" | { failure: LoadFailure };

/** Keep the scene mounted across the code download, road preparation and first frame. */
export function useCruiseLoading() {
  const [load, setLoad] = useState<LoadView>({ share: 0, stage: "Getting the 3D road ready" });
  const [phase, setPhase] = useState<CruiseLoadPhase>("loading");
  const [slow, setSlow] = useState(false);

  function resetLoad() {
    setPhase("loading");
    setSlow(false);
    setLoad(loadView({ road: 0, model: 0, sound: 0 }));
  }

  return {
    overlay: (phase === "loading" || phase === "leaving") && (
      <CruiseLoadOverlay {...load} out={phase === "leaving"} slow={slow} onClear={() => setPhase("ready")} />
    ),
    controls: { phase, setPhase, setLoad, setSlow, resetLoad },
  };
}

export type CruiseLoadControls = ReturnType<typeof useCruiseLoading>["controls"];

export function CruiseLoading({ children }: { children?: (controls: CruiseLoadControls) => React.ReactNode }) {
  const { overlay, controls } = useCruiseLoading();
  return (
    <div className="relative h-dvh">
      {overlay}
      {children?.(controls)}
    </div>
  );
}

export function CruiseLoadOverlay({ name, share, stage, out, slow, onClear }: {
  name?: string;
  share: number;
  stage: string;
  out?: boolean;
  slow?: boolean;
  onClear?: () => void;
}) {
  return (
    <div className="cruise-overlay cruise-load" data-out={out ? "1" : undefined} onAnimationEnd={(event) => {
      if (out && event.target === event.currentTarget) onClear?.();
    }}>
      <LoadingScene name={name} share={share} stage={stage} slow={slow && !out} />
      <CruiseBack />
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
