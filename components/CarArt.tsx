import { cardOf } from "../lib/vehicles/garage";
import type { VehicleConfig } from "../lib/vehicles/types";
import { Silhouette } from "./Silhouette";

/**
 * A vehicle's picture: the studio render of its model where there is one, or a plain grey
 * outline. `flip` turns it to face left.
 */
export function CarArt({ v, className = "", flip = false }: { v: Pick<VehicleConfig, "id" | "ui">; className?: string; flip?: boolean }) {
  const card = cardOf(v);
  const classes = `${flip ? "-scale-x-100" : ""} ${className}`;
  if (card) {
    return (
      <div className={`car-art relative ${classes}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={card}
          alt=""
          loading="lazy"
          decoding="async"
          className="car-art-image"
          onError={(event) => event.currentTarget.parentElement?.setAttribute("data-image-error", "")}
        />
        <Silhouette kind={v.ui.silhouette} accent="#a1a1aa" className="car-art-fallback" />
      </div>
    );
  }
  return <Silhouette kind={v.ui.silhouette} accent="#a1a1aa" className={classes} />;
}
