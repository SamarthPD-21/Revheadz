import * as THREE from "three";
import { smoothstep } from "./noise";
import { surfaceY, type RoadPoint } from "./road";

export type Receiver = "road" | "water";

/** Wetness above which the road holds enough water to mirror anything. */
export const WET_ROAD = 0.55;
/** Geometry this far under the mirror is still drawn, so there's no seam where things meet it. */
const CLIP_BIAS = 0.03;
/** The mirrored camera's far plane, as a multiple of the main one's: tilting the near plane skews it. */
const FAR_SCALE = 4;
const JUMP_M = 6;
const JUMP_COS = Math.cos(0.35 / 2);
/** Frames a still picture is kept before it is drawn again (the light moves on). */
const REFRESH_FRAMES = 30;

export function reflectPoint(plane: THREE.Plane, point: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  const distance = plane.distanceToPoint(point);
  return out.copy(point).addScaledVector(plane.normal, -2 * distance);
}

export function reflectDirection(plane: THREE.Plane, direction: THREE.Vector3, out: THREE.Vector3): THREE.Vector3 {
  return out.copy(direction).reflect(plane.normal);
}

/**
 * Tilts a perspective projection's near plane onto `clip` (in view space, positive side kept,
 * with the camera on its negative side).
 */
export function obliqueClip(projection: THREE.Matrix4, clip: THREE.Vector4): void {
  const e = projection.elements;
  const x = (Math.sign(clip.x) + e[8]) / e[0];
  const y = (Math.sign(clip.y) + e[9]) / e[5];
  const scale = 2 / (clip.x * x + clip.y * y - clip.z + (clip.w * (1 + e[10])) / e[14]);
  e[2] = clip.x * scale;
  e[6] = clip.y * scale;
  e[10] = clip.z * scale + 1;
  e[14] = clip.w * scale;
}

const at = new THREE.Vector3();
const ahead = new THREE.Vector3();
const viewPlane = new THREE.Plane();
const viewClip = new THREE.Vector4();

/** How much more than the main view the mirror takes in, across and down. */
export const MIRROR_OVERSCAN = 1.2;

/** Places `out` as the mirror image of `source`, clipped at the plane. */
export function mirrorCamera(plane: THREE.Plane, source: THREE.PerspectiveCamera, out: THREE.PerspectiveCamera): THREE.PerspectiveCamera {
  reflectPoint(plane, at.setFromMatrixPosition(source.matrixWorld), out.position);
  reflectDirection(plane, ahead.setFromMatrixColumn(source.matrixWorld, 1).normalize(), out.up);
  reflectDirection(plane, ahead.setFromMatrixColumn(source.matrixWorld, 2).normalize().negate(), ahead);
  out.lookAt(ahead.add(out.position));
  out.updateMatrixWorld();
  out.projectionMatrix.copy(source.projectionMatrix);
  const e = out.projectionMatrix.elements;
  // a little wider than the screen, so the picture's faded rim falls outside it
  e[0] /= MIRROR_OVERSCAN;
  e[5] /= MIRROR_OVERSCAN;
  e[8] /= MIRROR_OVERSCAN;
  e[9] /= MIRROR_OVERSCAN;
  const near = source.near, far = source.far * FAR_SCALE;
  e[10] = -(far + near) / (far - near);
  e[14] = (-2 * far * near) / (far - near);
  viewPlane.copy(plane);
  viewPlane.constant += CLIP_BIAS;
  viewPlane.applyMatrix4(out.matrixWorldInverse);
  obliqueClip(out.projectionMatrix, viewClip.set(viewPlane.normal.x, viewPlane.normal.y, viewPlane.normal.z, viewPlane.constant));
  out.projectionMatrixInverse.copy(out.projectionMatrix).invert();
  return out;
}

const tangent = new THREE.Vector3();
const across = new THREE.Vector3();
const normal = new THREE.Vector3();
const probe = new THREE.Vector3();

/**
 * The plane of the road through `samples[1]`, written to `out`, and how far it can be trusted
 * (0..1): none on crests, sharp bends or steep grades.
 */
export function fitRoadPlane(samples: readonly RoadPoint[], out: THREE.Plane): number {
  const centre = samples[1];
  const bank = centre.y - surfaceY(centre, 1);
  tangent.set(Math.cos(centre.heading), centre.grade, Math.sin(centre.heading));
  across.set(-Math.sin(centre.heading), -bank, Math.cos(centre.heading));
  normal.crossVectors(across, tangent).normalize();
  out.setFromNormalAndCoplanarPoint(normal, probe.set(centre.x, centre.y, centre.z));
  let deviation = 0, curvature = 0, grade = 0;
  for (let i = 0; i < samples.length; i++) {
    const p = samples[i];
    const x = -Math.sin(p.heading), z = Math.cos(p.heading);
    const half = p.halfWidth ?? 4.2;
    for (let side = -1; side <= 1; side++) {
      const d = side * half;
      deviation = Math.max(deviation, Math.abs(out.distanceToPoint(probe.set(p.x + x * d, surfaceY(p, d), p.z + z * d))));
    }
    curvature = Math.max(curvature, Math.abs(p.curvature));
    grade = Math.max(grade, Math.abs(p.grade));
  }
  return (1 - smoothstep(0.08, 0.25, deviation)) * (1 - smoothstep(1 / 220, 1 / 120, curvature)) * (1 - smoothstep(0.07, 0.095, grade));
}

/** At most one mirror: the wet road just ahead if it is flat enough, else the water in view. */
export function chooseReceiver(wet: number, roadConfidence: number, waterVisible: boolean): Receiver | null {
  if (wet > WET_ROAD && roadConfidence > 0) return "road";
  return waterVisible ? "water" : null;
}

/**
 * When to redraw the reflection: at most every second frame while things move, at once after a
 * jump or a change of receiver, and only now and then while nothing changes. `state` starts with
 * the camera's position and quaternion; anything after that is compared for change.
 */
export class ReflectionSchedule {
  private readonly last: Float64Array;
  private receiver: Receiver | null = null;
  private age = 0;

  constructor(size: number) {
    this.last = new Float64Array(size);
  }

  due(receiver: Receiver | null, state: Float64Array): boolean {
    if (!receiver) {
      this.reset();
      return false;
    }
    this.age++;
    const last = this.last;
    let due = receiver !== this.receiver;
    if (!due) {
      const moved = Math.hypot(state[0] - last[0], state[1] - last[1], state[2] - last[2]);
      const turned = Math.abs(state[3] * last[3] + state[4] * last[4] + state[5] * last[5] + state[6] * last[6]);
      due = moved > JUMP_M || turned < JUMP_COS;
    }
    if (!due && this.age >= 2) {
      due = this.age >= REFRESH_FRAMES;
      for (let i = 0; !due && i < last.length; i++) due = Math.abs(state[i] - last[i]) > 1e-4;
    }
    if (!due) return false;
    this.receiver = receiver;
    this.age = 0;
    last.set(state);
    return true;
  }

  reset(): void {
    this.receiver = null;
  }
}
