export const CAMERA_MODES = ["chase", "far", "hood", "drone", "cinematic"] as const;
export type CameraMode = typeof CAMERA_MODES[number];

export function cameraModeOf(value: unknown): CameraMode {
  if (typeof value !== "string") return "chase";
  switch (value.trim().toLowerCase()) {
    case "chase": case "far": case "hood": case "drone": case "cinematic": return value.trim().toLowerCase() as CameraMode;
    case "bonnet": return "hood";
    case "film": return "cinematic";
    case "cockpit": case "interior": return "hood";
    default: return "chase";
  }
}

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
