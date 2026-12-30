/**
 * Cars with an authored 3D model (a .glb made in Blender or downloaded) in
 * public/vehicles/<id>/. Every car not listed here keeps its procedural body, so models can be
 * added one car at a time. Only listed cars are fetched, so there are no 404s for the rest.
 */
export interface ModelEntry {
  /** File name inside public/vehicles/<id>/. */
  file: string;
  /** Extra turn about the vertical axis, degrees, if the model was exported facing the wrong way. */
  yawDeg?: number;
  /** Repaint every material whose name starts with "paint" in the car's accent colour. */
  repaint?: boolean;
  /** The file's wheel_* and brake_* names were given with its nose taken to be its tail. */
  swapWheelNames?: boolean;
  /** The file's head* and tail* materials were likewise given to the wrong ends. */
  swapLamps?: boolean;
}

/** A wheel or caliper name seen from the other direction: front is rear, and left is right. */
export function turnedPartName(name: string): string {
  return name.replace(/^(wheel_?|brake_)([fr])([lr])/i, (_, part: string, end: string, side: string) =>
    `${part}${end.toUpperCase() === "F" ? "R" : "F"}${side.toUpperCase() === "L" ? "R" : "L"}`);
}

/**
 * Downloaded 3D models fitted in Blender for the full roster, including single-seaters and bikes.
 * Adapted donor models are identified in the model credits. Repaint uses the garage accent.
 */
export const MODELS: Record<string, ModelEntry> = {
  supra_mk4: { file: "model.glb", repaint: true },
  skyline_r34: { file: "model.glb" },
  twin_turbo_v6: { file: "model.glb" },
  rx7_fd: { file: "model.glb" },
  honda_s2000: { file: "model.glb" },
  subaru_sti: { file: "model.glb" },
  jdm_i6_turbo: { file: "model.glb" },
  synth_v6: { file: "model.glb" },
  ferrari_f40: { file: "model.glb", repaint: true },
  lexus_lfa: { file: "model.glb" },
  porsche_gt3rs: { file: "model.glb" },
  v10_supercar: { file: "model.glb" },
  aventador_svj: { file: "model.glb" },
  pagani_zonda: { file: "model.glb" },
  bugatti_chiron: { file: "model.glb" },
  gt_racer: { file: "model.glb" },
  audi_r8_v10: { file: "model.glb" },
  corvette_z06: { file: "model.glb" },
  mustang_gt: { file: "model.glb" },
  hellcat: { file: "model.glb" },
  muscle_v8: { file: "model.glb" },
  twin_turbo_i6: { file: "model.glb" },
  bmw_m3_e46: { file: "model.glb" },
  amg_c63: { file: "model.glb", repaint: true },
  flat6_sports: { file: "model.glb", repaint: true },
  v12_gt: { file: "model.glb" },
  hot_hatch: { file: "model.glb" },
  rotary_twin: { file: "model.glb" },
  boxer4_rally: { file: "model.glb" },
  ferrari_f2004: { file: "model.glb", yawDeg: 180, swapWheelNames: true },
  gp_racer: { file: "model.glb", yawDeg: 180, swapWheelNames: true },
  ninja_h2: { file: "model.glb", yawDeg: 180, swapWheelNames: true, swapLamps: true },
  panigale_v4: { file: "model.glb" },
  superbike_i4: { file: "model.glb" },
  vtwin_cruiser: { file: "model.glb", yawDeg: 180, swapWheelNames: true, swapLamps: true },
};
