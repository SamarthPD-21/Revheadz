"use client";

import dynamic from "next/dynamic";
import { preload } from "react-dom";
import type { VehicleConfig } from "../../lib/vehicles/types";
import { CruiseLoading, LoadingCar, loadingCarOf } from "../LoadingStage";
import type { PickerVehicle } from "../VehiclePicker";
import type { Neighbour } from "./CruiseView";

// WebGL, Web Audio and requestAnimationFrame: client-only, no SSR. three.js loads only here.
const CruiseView = dynamic(() => import("./CruiseView"), {
  ssr: false,
});

export function CruiseLoader(props: { vehicle: VehicleConfig; prev: Neighbour; next: Neighbour; maxKmh: number; garage: PickerVehicle[]; modelUrl?: string }) {
  if (props.modelUrl) {
    preload(props.modelUrl, { as: "fetch", crossOrigin: "anonymous" });
    preload("/draco/draco_wasm_wrapper.js", { as: "fetch", crossOrigin: "anonymous" });
    preload("/draco/draco_decoder.wasm", { as: "fetch", crossOrigin: "anonymous" });
  }
  return (
    <LoadingCar.Provider value={loadingCarOf(props.vehicle)}>
      <CruiseLoading key={props.vehicle.id}>
        {(controls) => <CruiseView {...props} loadControls={controls} />}
      </CruiseLoading>
    </LoadingCar.Provider>
  );
}
