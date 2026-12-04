"use client";

import dynamic from "next/dynamic";
import type { VehicleConfig } from "../lib/vehicles/types";
import { DriveLoading, LoadingCar } from "./LoadingStage";
import type { Neighbour } from "./Simulator";
import type { PickerVehicle } from "./VehiclePicker";

// The simulator touches AudioContext, canvas and requestAnimationFrame: client-only, no SSR.
const Simulator = dynamic(() => import("./Simulator"), {
  ssr: false,
  loading: DriveLoading,
});

export function SimulatorLoader(props: { vehicle: VehicleConfig; prev: Neighbour; next: Neighbour; maxKmh: number; garage: PickerVehicle[] }) {
  return (
    <LoadingCar.Provider value={{ name: props.vehicle.name, accent: props.vehicle.ui.accent }}>
      <Simulator key={props.vehicle.id} {...props} />
    </LoadingCar.Provider>
  );
}
