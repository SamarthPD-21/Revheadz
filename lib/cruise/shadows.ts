import { Matrix4, Vector3 } from "three";

const basis = new Matrix4();
const inverse = new Matrix4();
const origin = new Vector3();
const up = new Vector3(0, 1, 0);

/** Quantise in the light's plane, so moving the car doesn't move the shadow texel grid. */
export function snapShadowFocus(focus: Vector3, direction: Vector3, span: number, size: number, out: Vector3): Vector3 {
  basis.lookAt(direction, origin, up);
  inverse.copy(basis).transpose();
  out.copy(focus).applyMatrix4(inverse);
  const texel = span / size;
  out.x = Math.round(out.x / texel) * texel;
  out.y = Math.round(out.y / texel) * texel;
  return out.applyMatrix4(basis);
}
