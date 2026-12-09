import { CAMERA_MODES, type CameraMode } from "./scene";

export const CAMERA_LABEL: Record<CameraMode, string> = {
  chase: "Chase",
  far: "Far",
  hood: "Bonnet",
  drone: "Drone",
  cinematic: "Film",
};

export function nextCameraMode(mode: CameraMode): CameraMode {
  return CAMERA_MODES[(CAMERA_MODES.indexOf(mode) + 1) % CAMERA_MODES.length];
}
