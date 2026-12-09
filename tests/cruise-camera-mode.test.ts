import { describe, expect, it } from "vitest";
import { CAMERA_LABEL, nextCameraMode } from "../components/cruise/cameraMode";

describe("nextCameraMode", () => {
  it("cycles through camera modes in order and wraps", () => {
    expect(nextCameraMode("chase")).toBe("far");
    expect(nextCameraMode("far")).toBe("hood");
    expect(nextCameraMode("hood")).toBe("drone");
    expect(nextCameraMode("drone")).toBe("cinematic");
    expect(nextCameraMode("cinematic")).toBe("chase");
  });

  it("has a label for each mode", () => {
    for (const mode of ["chase", "far", "hood", "drone", "cinematic"] as const) {
      expect(CAMERA_LABEL[mode].length).toBeGreaterThan(0);
    }
  });
});
