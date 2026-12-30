import * as THREE from "three";
import { FullScreenQuad, Pass } from "three/examples/jsm/postprocessing/Pass.js";
import { BEAM_ANGLE, BEAM_PROFILES, type Beam } from "../../lib/cruise/headlights";
import { SCATTER_FOOTPRINT, SCATTER_SAMPLES, beamBounds, sunScreenFade, type BeamBounds, type ScatterQuality } from "../../lib/cruise/scattering";
import { FOG_CELL, FOG_GRID, FOG_HEIGHT_MIN, FOG_HEIGHT_SPAN, FOG_SAMPLES, HEIGHT_FOG, MARCH_STEP_AT, NEGLIGIBLE_MIST } from "../../lib/cruise/heightFog";
import { WATER_Y } from "../../lib/cruise/road";

/** The ground under the mist, as the world keeps it. */
export interface FogField {
  readonly texture: THREE.Texture;
  /** Lattice index of the texture's first texel, x and z. */
  readonly origin: THREE.Vector2;
  ready: boolean;
}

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
  /** How much low mist the air holds, 0..1. */
  mist = 0;
  terrain: FogField | null = null;
  /** The mist's colour away from the sun and towards it, linear. */
  readonly mistColor = new THREE.Color(0.5, 0.6, 0.7);
  readonly mistSunColor = new THREE.Color(0.7, 0.6, 0.5);
}

/** Below this a contribution cannot be seen, and is not drawn. */
const NEGLIGIBLE = 0.004;
/** In-scattered light per metre of lit air, for the low beam at full density. */
const BEAM_GAIN = 0.065;
const BOUNDS: Record<Beam, BeamBounds> = { low: beamBounds("low"), high: beamBounds("high") };
const UP = new THREE.Vector3(0, 1, 0);

const VERTEX = `out vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const f = (n: number) => n.toFixed(5);

// the mist: the density and march steps of lib/cruise/heightFog
const MIST = `
uniform sampler2D tGround;
uniform vec2 uGroundOrigin;
uniform mat4 uCameraWorld;
uniform vec3 uSunView;
uniform float uMist;
uniform int uFogSamples;
layout(location = 1) out highp vec4 outMist;

float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
// patches anchored to the world, so they stay put as the car drives through
float patches(vec2 p) {
  vec2 i = floor(p);
  vec2 g = fract(p);
  g = g * g * (3.0 - 2.0 * g);
  float a = hash(mod(i, 289.0)), b = hash(mod(i + vec2(1.0, 0.0), 289.0));
  float c = hash(mod(i + vec2(0.0, 1.0), 289.0)), d = hash(mod(i + vec2(1.0, 1.0), 289.0));
  return mix(mix(a, b, g.x), mix(c, d, g.x), g.y);
}
float mistDensity(vec3 p) {
  vec3 ground = texture(tGround, (p.xz / ${f(FOG_CELL)} - uGroundOrigin + 0.5) / ${f(FOG_GRID)}).rgb;
  float above = p.y - max(ground.r * ${f(FOG_HEIGHT_SPAN)} + ${f(FOG_HEIGHT_MIN)}, ${f(WATER_Y)});
  float here = min(1.0, ${f(HEIGHT_FOG.base)} + ${f(HEIGHT_FOG.valley)} * ground.g + ${f(HEIGHT_FOG.water)} * ground.b);
  float n = patches(p.xz / 70.0);
  if (uFogSamples > 6) n = mix(n, patches(p.xz / 23.0 + 17.0), 0.35);
  return ${f(HEIGHT_FOG.peak)} * uMist * here * exp(-max(above, 0.0) / ${f(HEIGHT_FOG.scale)}) * (0.45 + 1.1 * n);
}
// the share of light left at the nearest and the farthest depth under this texel
vec2 mistThrough(vec3 dir, float nearDist, float farDist) {
  vec3 eye = uCameraWorld[3].xyz;
  vec3 ray = mat3(uCameraWorld) * dir;
  float len = min(farDist, ${f(HEIGHT_FOG.max)}) - ${f(HEIGHT_FOG.start)};
  if (len <= 0.0) return vec2(1.0);
  float stopNear = min(nearDist, ${f(HEIGHT_FOG.max)});
  vec2 depth = vec2(0.0);
  float from = 0.0;
  for (int k = 0; k < 10; k++) {
    if (k >= uFogSamples) break;
    float s = float(k + 1) / float(uFogSamples);
    float to = len * s * (0.35 + 0.65 * s);
    float stride = to - from;
    float a = ${f(HEIGHT_FOG.start)} + from;
    // the same place in every texel's step: a per-pixel offset shows as a weave once upsampled
    float density = mistDensity(eye + ray * (a + stride * ${f(MARCH_STEP_AT)}));
    depth += density * vec2(clamp(stopNear - a, 0.0, stride), stride);
    from = to;
  }
  return exp(-depth);
}`;

const FRAGMENT = `
uniform sampler2D tDepth, tLamp;
uniform vec2 uClip, uTexel, uSunUv;
uniform mat4 uProjectionInverse;
uniform vec3 uSunDir, uSunColor, uLampEye, uLampColor, uWedge;
uniform mat3 uViewToLamp;
uniform float uSunStrength, uBeam, uReach, uTanAngle, uFog;
uniform int uSunSamples, uConeSamples;
in vec2 vUv;
layout(location = 0) out highp vec4 outScatter;
${MIST}

// nearest and farthest
vec2 footprintDepth() {
  vec2 depth = vec2(1.0, 0.0);
  for (int x = 0; x < ${SCATTER_FOOTPRINT.length}; x++) {
    for (int y = 0; y < ${SCATTER_FOOTPRINT.length}; y++) {
      float d = texture(tDepth, vUv + uTexel * (vec2(x, y) + ${SCATTER_FOOTPRINT[0].toFixed(1)})).r;
      depth = vec2(min(depth.x, d), max(depth.y, d));
    }
  }
  return depth;
}
float viewZ(float depth) { return uClip.x * uClip.y / (uClip.y - depth * (uClip.y - uClip.x)); }
float sky(vec2 uv) { return step(0.999999, texture(tDepth, uv).r); }

// keeps the part of the span where c0 + c1 t <= 0
void clipSpan(inout vec2 span, float c0, float c1) {
  if (c1 > 1e-6) span.y = min(span.y, -c0 / c1);
  else if (c1 < -1e-6) span.x = max(span.x, -c0 / c1);
  else if (c0 > 0.0) span.y = -1.0;
}

void main() {
  // the nearest depth under this texel, so the car, posts and ridges keep their outlines
  vec2 depth = footprintDepth();
  float z = viewZ(depth.x);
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
        float lit = texture(tLamp, p.xy / max(p.z, 0.3) / uTanAngle * 0.5 + 0.5).r;
        float r = length(p);
        float fall = (1.0 - smoothstep(0.5, 1.0, r / uReach)) / (1.0 + 0.008 * r * r);
        float fogged = uFog * (t + r);
        sum += lit * fall * exp(-fogged * fogged) * s;
      }
      color += uLampColor * min(sum * 2.0 * len / float(uConeSamples) * uBeam, 0.3);
    }
  }

  outScatter = vec4(color, z);
  float farZ = viewZ(depth.y);
  vec2 through = uMist > 0.0 ? mistThrough(dir, dist, farZ * stretch) : vec2(1.0);
  outMist = vec4(through, farZ, pow(max(dot(dir, uSunView), 0.0), 6.0));
}`;

/**
 * Light the air scatters towards the eye, at a quarter of the frame's width and height: shafts from
 * a low sun and the headlight beams in damp air. It only adds light (the fog keeps its own
 * dimming), into its own target; the output pass lays it over the frame using the scene's depth.
 */
export class VolumetricPass extends Pass {
  readonly target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false, count: 2 });
  quality: ScatterQuality = "off";
  /** Set while loading, to link the program with a frame that draws it. */
  warming = false;
  /** Whether this frame has anything to show, and so needs the scene's depth. */
  active = false;
  readonly material = new THREE.ShaderMaterial({
    name: "Volumetric",
    glslVersion: THREE.GLSL3,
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
      tGround: { value: null as THREE.Texture | null },
      uGroundOrigin: { value: new THREE.Vector2() },
      uCameraWorld: { value: new THREE.Matrix4() },
      uSunView: { value: new THREE.Vector3(0, 1, 0) },
      uMist: { value: 0 },
      uFogSamples: { value: 0 },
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
    const terrain = inputs.terrain;
    const mist = on && inputs.mist >= NEGLIGIBLE_MIST && terrain !== null && terrain.ready;
    this.enabled = on && (sun || beam || mist || this.warming);
    this.active = false;
    u.uSunStrength.value = 0;
    u.uBeam.value = 0;
    u.uMist.value = 0;
    if (!this.enabled) return;
    camera.updateMatrixWorld();
    if (sun) this.aimSun();
    if (beam) this.aimLamp();
    if (mist) {
      u.uMist.value = inputs.mist;
      u.tGround.value = terrain.texture;
      u.uGroundOrigin.value.copy(terrain.origin);
      u.uCameraWorld.value.copy(camera.matrixWorld);
      u.uSunView.value.copy(inputs.sunDirection).transformDirection(camera.matrixWorldInverse);
    }
    u.uFogSamples.value = FOG_SAMPLES[this.quality];
    this.active = this.warming || mist || u.uSunStrength.value > 0 || u.uBeam.value > 0;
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

  /** Whether this frame's second attachment holds mist to lay over the scene. */
  get misty(): boolean {
    return this.active && this.material.uniforms.uMist.value > 0;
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
