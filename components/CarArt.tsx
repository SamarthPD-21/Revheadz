import { useEffect, useRef, useState } from "react";
import { versioned } from "../lib/assets/versioned";
import { MODELS } from "../lib/cruise/models";
import type { Silhouette as Kind, VehicleConfig } from "../lib/vehicles/types";
import { Silhouette } from "./Silhouette";

export type ArtLoadState = "loading" | "ready" | "error";

export interface ArtLoad {
  src: string | null;
  state: ArtLoadState;
}

export function artLoadState(load: ArtLoad, src: string | null): ArtLoadState {
  return src !== null && load.src === src ? load.state : "loading";
}

export interface DecodableImage {
  complete: boolean;
  naturalWidth: number;
  decode?: () => Promise<void>;
}

/** Resolves to ready only once the browser has decoded usable pixels for the current source. */
export function decodeArtImage(img: DecodableImage): Promise<ArtLoadState> {
  if (!img.complete) return Promise.resolve("loading");
  if (img.naturalWidth === 0) return Promise.resolve("error");
  if (typeof img.decode !== "function") return Promise.resolve("ready");
  return img.decode().then(
    () => (img.naturalWidth > 0 ? "ready" : "error"),
    () => "error",
  );
}

type VehicleArtImageProps = {
  src: string;
  kind: Kind;
  imageClassName: string;
  silhouetteClassName: string;
  loading?: "eager" | "lazy";
};

/**
 * A vehicle picture over its silhouette. The silhouette shows from the first paint and stays
 * until the real image has decoded; a missing source or failed decode keeps it in place.
 */
export function VehicleArtImage(props: VehicleArtImageProps) {
  return <VehicleArtImageContent key={props.src} {...props} />;
}

function VehicleArtImageContent({
  src,
  kind,
  imageClassName,
  silhouetteClassName,
  loading = "lazy",
}: VehicleArtImageProps) {
  const imgRef = useRef<HTMLImageElement>(null);
  const [load, setLoad] = useState<ArtLoad>({ src: null, state: "loading" });
  const state = artLoadState(load, src);

  useEffect(() => {
    const img = imgRef.current;
    if (!img) return;
    let cancelled = false;
    const settle = (next: ArtLoadState) => {
      if (!cancelled) setLoad({ src, state: next });
    };
    const check = () => {
      void decodeArtImage(img).then((next) => {
        if (next !== "loading") settle(next);
      });
    };
    const onLoad = () => check();
    const onError = () => settle("error");
    img.addEventListener("load", onLoad);
    img.addEventListener("error", onError);
    check();
    return () => {
      cancelled = true;
      img.removeEventListener("load", onLoad);
      img.removeEventListener("error", onError);
    };
  }, [src]);

  return (
    <>
      <Silhouette
        kind={kind}
        accent="#a1a1aa"
        className={`${silhouetteClassName}${state === "ready" ? " art-silhouette-hidden" : ""}`}
      />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={imgRef}
        src={src}
        alt=""
        loading={loading}
        decoding="async"
        className={imageClassName}
        data-art-state={state}
      />
    </>
  );
}

/**
 * A vehicle's picture: the studio render of its model where there is one, or a plain grey
 * outline. `flip` turns it to face left.
 */
export function CarArt({ v, className = "", flip = false }: { v: Pick<VehicleConfig, "id" | "ui">; className?: string; flip?: boolean }) {
  const card = MODELS[v.id] ? versioned(`/vehicles/${v.id}/card.webp`) : null;
  const classes = `${flip ? "-scale-x-100" : ""} ${className}`;
  if (card) {
    return (
      <div className={`car-art relative ${classes}`}>
        <VehicleArtImage
          src={card}
          kind={v.ui.silhouette}
          imageClassName="car-art-image"
          silhouetteClassName="car-art-fallback"
        />
      </div>
    );
  }
  return <Silhouette kind={v.ui.silhouette} accent="#a1a1aa" className={classes} />;
}
