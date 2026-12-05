"use client";

import dynamic from "next/dynamic";
import { preload } from "react-dom";
import type { VehicleConfig } from "../../lib/vehicles/types";
import { CruiseLoading, LoadingCar } from "../LoadingStage";
import type { PickerVehicle } from "../VehiclePicker";
import type { Neighbour } from "./CruiseView";

// WebGL, Web Audio and requestAnimationFrame: client-only, no SSR. three.js loads only here.
const CruiseView = dynamic(() => import("./CruiseView"), {
  ssr: false,
  loading: CruiseLoading,
});

export function CruiseLoader(props: { vehicle: VehicleConfig; prev: Neighbour; next: Neighbour; maxKmh: number; garage: PickerVehicle[]; modelUrl?: string }) {
  if (props.modelUrl) {
    preload(props.modelUrl, { as: "fetch", crossOrigin: "anonymous" });
    preload("/draco/draco_wasm_wrapper.js", { as: "fetch", crossOrigin: "anonymous" });
    preload("/draco/draco_decoder.wasm", { as: "fetch", crossOrigin: "anonymous" });
  }
  return (
    <LoadingCar.Provider value={{ name: props.vehicle.name, accent: props.vehicle.ui.accent }}>
      <CruiseView key={props.vehicle.id} {...props} />
    </LoadingCar.Provider>
  );
}
