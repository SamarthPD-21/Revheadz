import type * as THREE from "three";
import { extractFrustumPlanes, type Frustum } from "./visibility";

/**
 * The frustum the sun's shadow map will be drawn with this frame. The renderer only moves the light's own
 * shadow camera while drawing, so `view` is placed here the way it will be, from where the light stands now.
 */
export function shadowFrustum(sun: THREE.DirectionalLight, view: THREE.OrthographicCamera, out: Frustum): Frustum {
  const box = sun.shadow.camera;
  view.left = box.left; view.right = box.right; view.top = box.top; view.bottom = box.bottom;
  view.near = box.near; view.far = box.far; view.zoom = box.zoom;
  view.updateProjectionMatrix();
  view.position.copy(sun.position);
  view.lookAt(sun.target.position);
  view.updateMatrixWorld();
  // the view's own inverse is the product's scratch: the next placement rebuilds it
  view.matrixWorldInverse.premultiply(view.projectionMatrix);
  return extractFrustumPlanes(view.matrixWorldInverse.elements, out);
}
