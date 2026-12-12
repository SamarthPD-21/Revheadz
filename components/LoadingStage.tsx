"use client";

import { createContext, useContext } from "react";
import { LogoMark } from "./Logo";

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

export function CruiseLoadOverlay({ name, share, stage, out, onClear }: {
  name?: string;
  share: number;
  stage: string;
  out?: boolean;
  onClear?: () => void;
}) {
  return (
    <div className="cruise-overlay cruise-load" data-out={out ? "1" : undefined} onAnimationEnd={out ? onClear : undefined}>
      <div className="cruise-load-content">
        <p className="cruise-load-car">{name}</p>
        <div className="cruise-load-bar" role="progressbar" aria-label="Loading the road, the car and its sounds" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)}>
          <span style={{ transform: `scaleX(${share})` }} />
        </div>
        <p className="cruise-loading" role="status">{stage}</p>
      </div>
    </div>
  );
}
