import * as THREE from "three";
import { FullScreenQuad, Pass } from "three/examples/jsm/postprocessing/Pass.js";
import { BEAM_ANGLE, BEAM_PROFILES, type Beam } from "../../lib/cruise/headlights";
import { SCATTER_FOOTPRINT, SCATTER_SAMPLES, beamBounds, sunScreenFade, type BeamBounds, type ScatterQuality } from "../../lib/cruise/scattering";

/** What lights the air this frame. The scene writes it; all of it is in world space. */
export class ScatterInputs {
  readonly sunDirection = new THREE.Vector3(0, 1, 0);
  readonly sunColor = new THREE.Color(1, 1, 1);
  sunStrength = 0;
  readonly lampPosition = new THREE.Vector3();
  readonly lampTarget = new THREE.Vector3(1, 0, 0);
  readonly lampColor = new THREE.Color(1, 1, 1);
  lampMap: THREE.Texture | null = null;
  lampPower = 0;
  beam: Beam = "low";
  /** How much the air shows the beam, 0..1; 0 with the lamps off or in clear air. */
  beamDensity = 0;
  fogDensity = 0;
}

/** Below this a contribution cannot be seen, and is not drawn. */
const NEGLIGIBLE = 0.004;
/** In-scattered light per metre of lit air, for the low beam at full density. */
const BEAM_GAIN = 0.065;
const BOUNDS: Record<Beam, BeamBounds> = { low: beamBounds("low"), high: beamBounds("high") };
const UP = new THREE.Vector3(0, 1, 0);

const VERTEX = "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";

const FRAGMENT = `
uniform sampler2D tDepth, tLamp;
uniform vec2 uClip, uTexel, uSunUv;
uniform mat4 uProjectionInverse;
uniform vec3 uSunDir, uSunColor, uLampEye, uLampColor, uWedge;
uniform mat3 uViewToLamp;
uniform float uSunStrength, uBeam, uReach, uTanAngle, uFog;
uniform int uSunSamples, uConeSamples;
varying vec2 vUv;

float nearestDepth() {
  float depth = 1.0;
  for (int x = 0; x < ${SCATTER_FOOTPRINT.length}; x++) {
    for (int y = 0; y < ${SCATTER_FOOTPRINT.length}; y++) {
      depth = min(depth, texture2D(tDepth, vUv + uTexel * (vec2(x, y) + ${SCATTER_FOOTPRINT[0].toFixed(1)})).r);
    }
  }
  return depth;
}
float sky(vec2 uv) { return step(0.999999, texture2D(tDepth, uv).r); }

// keeps the part of the span where c0 + c1 t <= 0
void clipSpan(inout vec2 span, float c0, float c1) {
  if (c1 > 1e-6) span.y = min(span.y, -c0 / c1);
  else if (c1 < -1e-6) span.x = max(span.x, -c0 / c1);
  else if (c0 > 0.0) span.y = -1.0;
}

void main() {
  // the nearest depth under this texel, so the car, posts and ridges keep their outlines
  float depth = nearestDepth();
  float z = uClip.x * uClip.y / (uClip.y - depth * (uClip.y - uClip.x));
  vec4 corner = uProjectionInverse * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 ray = corner.xyz / corner.w;
  ray /= -ray.z;
  float stretch = length(ray);
  vec3 dir = ray / stretch;
  float dist = z * stretch;
  vec3 color = vec3(0.0);

  if (uSunStrength > 0.0) {
    float lobe = pow(max(dot(dir, uSunDir), 0.0), 10.0);
    if (lobe > 0.002) {
      float seen = 0.0;
      vec2 spread = uTexel * 2.0;
      for (int i = 0; i < 10; i++) {
        if (i >= uSunSamples) break;
        vec2 uv = mix(vUv, uSunUv, (float(i) + 0.5) / float(uSunSamples) * 0.92);
        vec2 inside = smoothstep(vec2(0.0), vec2(0.06), uv) * smoothstep(vec2(0.0), vec2(0.06), 1.0 - uv);
        seen += 0.5 * (sky(uv + spread) + sky(uv - spread)) * inside.x * inside.y;
      }
      seen /= float(uSunSamples);
      // nearer things have less lit air in front of them
      color += uSunColor * (uSunStrength * lobe * seen * seen * (1.0 - exp(-dist * 0.03)));
    }
  }

  if (uBeam > 0.0) {
    // uWedge: cone slope, highest and lowest rise per metre
    vec3 o = uLampEye;
    vec3 v = uViewToLamp * dir;
    vec2 span = vec2(0.0, dist);
    clipSpan(span, 0.3 - o.z, -v.z);
    clipSpan(span, o.z - uReach, v.z);
    clipSpan(span, o.y - uWedge.y * o.z, v.y - uWedge.y * v.z);
    clipSpan(span, uWedge.z * o.z - o.y, uWedge.z * v.z - v.y);
    float k = uWedge.x * uWedge.x;
    float a = dot(v.xy, v.xy) - k * v.z * v.z;
    float b = dot(o.xy, v.xy) - k * o.z * v.z;
    float c = dot(o.xy, o.xy) - k * o.z * o.z;
    if (abs(a) < 1e-6) clipSpan(span, c, 2.0 * b);
    else {
      float disc = b * b - a * c;
      if (disc > 0.0) {
        float root = sqrt(disc);
        if (a > 0.0) span = vec2(max(span.x, (-b - root) / a), min(span.y, (-b + root) / a));
        else {
          float first = (-b + root) / a;
          if (min(span.y, first) > span.x) span.y = min(span.y, first);
          else span.x = max(span.x, (-b - root) / a);
        }
      } else if (a > 0.0) span.y = -1.0;
    }
    float len = span.y - span.x;
    if (len > 0.0) {
      float sum = 0.0;
      for (int i = 0; i < 6; i++) {
        if (i >= uConeSamples) break;
        // closer together at the near end, where the light is strongest
        float s = (float(i) + 0.5) / float(uConeSamples);
        float t = span.x + len * s * s;
        vec3 p = o + v * t;
        float lit = texture2D(tLamp, p.xy / max(p.z, 0.3) / uTanAngle * 0.5 + 0.5).r;
        float r = length(p);
        float fall = (1.0 - smoothstep(0.5, 1.0, r / uReach)) / (1.0 + 0.008 * r * r);
        float fogged = uFog * (t + r);
        sum += lit * fall * exp(-fogged * fogged) * s;
      }
      color += uLampColor * min(sum * 2.0 * len / float(uConeSamples) * uBeam, 0.3);
    }
  }

  gl_FragColor = vec4(color, z);
}`;

/**
 * Light the air scatters towards the eye, at a quarter of the frame's width and height: shafts from
 * a low sun and the headlight beams in damp air. It only adds light (the fog keeps its own
 * dimming), into its own target; the output pass lays it over the frame using the scene's depth.
 */
export class VolumetricPass extends Pass {
  readonly target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  quality: ScatterQuality = "off";
  /** Set while loading, to link the program with a frame that draws it. */
  warming = false;
  /** Whether this frame has anything to show, and so needs the scene's depth. */
  active = false;
  readonly material = new THREE.ShaderMaterial({
    name: "Volumetric",
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    blending: THREE.NoBlending,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      tDepth: { value: null as THREE.Texture | null },
      tLamp: { value: null as THREE.Texture | null },
      uClip: { value: new THREE.Vector2() },
      uTexel: { value: new THREE.Vector2() },
      uSunUv: { value: new THREE.Vector2() },
      uProjectionInverse: { value: new THREE.Matrix4() },
      uSunDir: { value: new THREE.Vector3() },
      uSunColor: { value: new THREE.Color() },
      uLampEye: { value: new THREE.Vector3() },
      uLampColor: { value: new THREE.Color() },
      uWedge: { value: new THREE.Vector3() },
      uViewToLamp: { value: new THREE.Matrix3() },
      uSunStrength: { value: 0 },
      uBeam: { value: 0 },
      uReach: { value: 1 },
      uTanAngle: { value: Math.tan(BEAM_ANGLE) },
      uFog: { value: 0 },
      uSunSamples: { value: 0 },
      uConeSamples: { value: 0 },
    },
  });
  private readonly quad = new FullScreenQuad(this.material);
  private readonly sunView = new THREE.Vector3();
  private readonly point = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly up = new THREE.Vector3();

  constructor(
    private readonly camera: THREE.PerspectiveCamera,
    private readonly source: THREE.WebGLRenderTarget,
    private readonly inputs: ScatterInputs,
  ) {
    super();
    this.needsSwap = false;
    this.enabled = false;
  }

  /** The size of the scene being scattered over; the pass draws at a quarter of it each way. */
  setSize(width: number, height: number): void {
    this.target.setSize(Math.max(1, Math.ceil(width / 4)), Math.max(1, Math.ceil(height / 4)));
    this.material.uniforms.uTexel.value.set(1 / Math.max(1, width), 1 / Math.max(1, height));
  }

  /**
   * Decides, before the scene is drawn, what this frame needs. `enabled` follows the light and the
   * weather alone, so turning the camera never moves the frame between the canvas and the composer.
   */
  prepare(): void {
    const { inputs, camera } = this;
    const u = this.material.uniforms;
    const on = this.quality !== "off";
    const sun = on && inputs.sunStrength > NEGLIGIBLE;
    const beam = on && inputs.beamDensity > NEGLIGIBLE && inputs.lampMap !== null;
    this.enabled = on && (sun || beam || this.warming);
    this.active = false;
    u.uSunStrength.value = 0;
    u.uBeam.value = 0;
    if (!this.enabled) return;
    camera.updateMatrixWorld();
    if (sun) this.aimSun();
    if (beam) this.aimLamp();
    this.active = this.warming || u.uSunStrength.value > 0 || u.uBeam.value > 0;
    const samples = SCATTER_SAMPLES[this.quality];
    u.uSunSamples.value = samples.sun;
    u.uConeSamples.value = samples.cone;
    u.uClip.value.set(camera.near, camera.far);
    u.uProjectionInverse.value.copy(camera.projectionMatrixInverse);
  }

  private aimSun(): void {
    const { inputs, camera } = this;
    const u = this.material.uniforms;
    const view = this.sunView.copy(inputs.sunDirection).transformDirection(camera.matrixWorldInverse);
    const forward = -view.z;
    if (forward <= 0.05) return;
    const at = this.point.copy(view).applyMatrix4(camera.projectionMatrix);
    const x = at.x * 0.5 + 0.5;
    const y = at.y * 0.5 + 0.5;
    const strength = inputs.sunStrength * sunScreenFade(forward, x, y);
    if (strength <= NEGLIGIBLE) return;
    u.uSunStrength.value = strength;
    u.uSunUv.value.set(x, y);
    u.uSunDir.value.copy(view);
    u.uSunColor.value.copy(inputs.sunColor);
  }

  private aimLamp(): void {
    const { inputs, camera, forward, right, up } = this;
    const u = this.material.uniforms;
    forward.copy(inputs.lampTarget).sub(inputs.lampPosition).normalize();
    right.crossVectors(forward, UP).normalize();
    up.crossVectors(right, forward);
    // the camera, seen from the lamp
    const eye = this.point.setFromMatrixPosition(camera.matrixWorld).sub(inputs.lampPosition);
    u.uLampEye.value.set(eye.dot(right), eye.dot(up), eye.dot(forward));
    const view = camera.matrixWorldInverse;
    right.transformDirection(view);
    up.transformDirection(view);
    forward.transformDirection(view);
    u.uViewToLamp.value.set(right.x, right.y, right.z, up.x, up.y, up.z, forward.x, forward.y, forward.z);
    const bounds = BOUNDS[inputs.beam];
    u.uWedge.value.set(bounds.slope, bounds.top, bounds.bottom);
    u.uReach.value = bounds.reach;
    u.uFog.value = inputs.fogDensity;
    u.uBeam.value = inputs.beamDensity * BEAM_GAIN * (inputs.lampPower / BEAM_PROFILES.low.intensity);
    u.uLampColor.value.copy(inputs.lampColor);
    u.tLamp.value = inputs.lampMap;
  }

  render(renderer: THREE.WebGLRenderer): void {
    if (!this.active) return;
    this.material.uniforms.tDepth.value = this.source.depthTexture;
    renderer.setRenderTarget(this.target);
    this.quad.render(renderer);
  }

  dispose(): void {
    this.target.dispose();
    this.material.dispose();
    this.quad.dispose();
  }
}
