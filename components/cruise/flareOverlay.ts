import * as THREE from "three";
import { flareFade } from "../../lib/cruise/scattering";

export interface FlareElement {
  texture: THREE.Texture;
  /** Pixels across. */
  size: number;
  /** 0 at the sun, 1 at its mirror image through the middle of the screen. */
  distance: number;
  color: THREE.Color;
}

export interface Flare {
  lens: THREE.Object3D;
  elements: readonly FlareElement[];
}

// the sun counts as hidden by whatever is drawn in the 16 px square round it
const VERTEX = `
uniform sampler2D tDepth;
uniform vec2 uSun, uAt, uScale, uProbe;
varying vec2 vUv;
varying float vSeen;
void main() {
  vUv = uv;
  float seen = 0.0;
  for (int x = -1; x <= 1; x++) {
    for (int y = -1; y <= 1; y++) {
      seen += step(0.999999, texture2D(tDepth, uSun * 0.5 + 0.5 + uProbe * vec2(x, y)).r);
    }
  }
  vSeen = seen / 9.0;
  gl_Position = vec4(position.xy * uScale + uAt, 0.0, 1.0);
}`;

const FRAGMENT = `
uniform sampler2D map;
uniform vec3 color;
uniform float uFade;
varying vec2 vUv;
varying float vSeen;
void main() {
  vec4 texel = texture2D(map, vUv);
  texel.a *= vSeen * uFade;
  gl_FragColor = vec4(texel.rgb * color, texel.a);
}`;

/**
 * The sun's lens flare, laid over a composed frame on the canvas. `Lensflare` itself copies pixels
 * out of the frame to find what hides the sun, which cannot be done from a multisampled target.
 */
export class FlareOverlay {
  private readonly material = new THREE.ShaderMaterial({
    name: "FlareOverlay",
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    blending: THREE.AdditiveBlending,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tDepth: { value: null as THREE.Texture | null },
      map: { value: null as THREE.Texture | null },
      color: { value: new THREE.Color() },
      uSun: { value: new THREE.Vector2() },
      uAt: { value: new THREE.Vector2() },
      uScale: { value: new THREE.Vector2() },
      uProbe: { value: new THREE.Vector2() },
      uFade: { value: 1 },
    },
  });
  private readonly geometry = new THREE.PlaneGeometry(2, 2);
  private readonly quad = new THREE.Mesh(this.geometry, this.material);
  private readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly point = new THREE.Vector3();

  constructor() {
    this.quad.frustumCulled = false;
  }

  /** Places the sun for this frame; false when none of its flare can reach the screen. */
  aim({ lens }: Flare, camera: THREE.Camera): boolean {
    camera.updateMatrixWorld();
    lens.updateWorldMatrix(true, false);
    const point = this.point.setFromMatrixPosition(lens.matrixWorld).applyMatrix4(camera.matrixWorldInverse);
    if (point.z > 0) return false;
    point.applyMatrix4(camera.projectionMatrix);
    const fade = flareFade(point.x, point.y);
    this.material.uniforms.uFade.value = fade;
    return fade > 0;
  }

  /** Draws the flare where `aim` placed it. `width` and `height` are the canvas's drawing buffer. */
  draw(renderer: THREE.WebGLRenderer, { elements }: Flare, depth: THREE.Texture, width: number, height: number): void {
    const point = this.point;
    const u = this.material.uniforms;
    u.tDepth.value = depth;
    u.uProbe.value.set(8 / width, 8 / height);
    // a sun just off the screen is hidden or seen by what is at the nearest edge
    const edgeX = 1 - 2 * u.uProbe.value.x;
    const edgeY = 1 - 2 * u.uProbe.value.y;
    u.uSun.value.set(THREE.MathUtils.clamp(point.x, -edgeX, edgeX), THREE.MathUtils.clamp(point.y, -edgeY, edgeY));
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(null);
    for (let i = 0; i < elements.length; i++) {
      const { texture, size, distance, color } = elements[i];
      u.map.value = texture;
      u.color.value.copy(color);
      u.uScale.value.set(size / width, size / height);
      u.uAt.value.set(point.x * (1 - 2 * distance), point.y * (1 - 2 * distance));
      this.material.uniformsNeedUpdate = true;
      renderer.render(this.quad, this.camera);
    }
    renderer.autoClear = autoClear;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}
