import * as THREE from "three";
import { smoothstep } from "../../lib/cruise/noise";
import { chooseReceiver, fitRoadPlane, mirrorCamera, ReflectionSchedule, WET_ROAD, type Receiver } from "../../lib/cruise/reflectionPlane";
import { WATER_Y, type RoadPoint } from "../../lib/cruise/road";
import { extractFrustumPlanes, makeFrustum } from "../../lib/cruise/visibility";

/** Only what is on this layer (and the lights) is seen in the mirror. */
export const REFLECTION_LAYER = 3;
/** How far out ground and roadside things are mirrored, m. */
const REACH_M: Record<Receiver, number> = { road: 260, water: 850 };
/** The stretch of road the plane is fitted to, m ahead of the car (the second is its middle). */
const FOOTPRINT = [4, 14, 24, 34];
const WATER_DISTANCES = [15, 40, 80, 150];
const WATER_ANGLES = [-0.45, 0, 0.45];
/** Frames between looks for water, unless the camera jumps. */
const WATER_EVERY = 8;

/** What the water and road shaders read: the picture, and where it applies. */
export class PlanarUniforms {
  readonly map = { value: null as THREE.Texture | null };
  readonly matrix = { value: new THREE.Matrix4() };
  readonly plane = { value: new THREE.Vector4(0, 1, 0, 0) };
  /** How strongly the water (x) and the road (y) show it. */
  readonly strength = { value: new THREE.Vector2() };
}

// Reproject onto the mean surface, then bend the ray by a fraction of
// the normal's deflection. Filter over the distorted pixel's footprint.
const waterMirror = `
  #if defined(RE_IndirectSpecular)
    if (uPlanarStrength.x > 0.0) {
      vec3 basePoint = vec3(vPlanarWorld.x, -uPlanarPlane.w, vPlanarWorld.z);
      vec4 clip = uPlanarMatrix * vec4(basePoint, 1.0);
      vec3 incident = normalize(basePoint - cameraPosition);
      vec3 n = inverseTransformDirection(normal, viewMatrix);
      vec3 bend = reflect(incident, n) - reflect(incident, uPlanarPlane.xyz);
      vec4 offset = uPlanarMatrix * vec4(bend, 0.0);
      vec2 uvBase = clip.xy / max(clip.w, 0.01);
      float verticalLimit = mix(0.003, 0.06, smoothstep(0.025, 0.32, abs(incident.y)));
      vec2 mirrorUV = uvBase + vec2(0.06, verticalLimit) * tanh(5.0 * (offset.xy - uvBase * offset.w));
      vec2 edge = smoothstep(vec2(0.0), vec2(0.08), min(mirrorUV, 1.0 - mirrorUV));
      vec2 pixels = mirrorUV * vec2(textureSize(uPlanarMap, 0));
      float span = max(length(dFdx(pixels)), length(dFdy(pixels)));
      float blur = 1.25 + 16.0 * material.roughness * material.roughness;
      vec4 picture = textureLod(uPlanarMap, mirrorUV, log2(max(span, blur)));
      float weight = uPlanarStrength.x * smoothstep(0.01, 0.25, clip.w) * edge.x * edge.y * picture.a
                   * (1.0 - smoothstep(0.23, 0.54, material.roughness));
      radiance = mix(radiance, min(picture.rgb / max(picture.a, 0.001), vec3(8.0)), weight);
    }
  #endif
  #include <lights_fragment_end>`;

/** Lets a material mix the mirrored picture into the light it reflects. */
export function applyPlanar(material: THREE.MeshStandardMaterial, uniforms: PlanarUniforms, kind: Receiver): void {
  const compile = material.onBeforeCompile;
  const key = material.customProgramCacheKey;
  // the default key is the hook's own source, which has to be read before the hook is wrapped
  const source = key === THREE.Material.prototype.customProgramCacheKey ? compile.toString() : null;
  material.customProgramCacheKey = () => `${source ?? key.call(material)}:planar:${kind}`;
  const road = kind === "road";
  material.onBeforeCompile = (shader, renderer) => {
    compile.call(material, shader, renderer);
    shader.uniforms.uPlanarMap = uniforms.map;
    shader.uniforms.uPlanarMatrix = uniforms.matrix;
    shader.uniforms.uPlanarPlane = uniforms.plane;
    shader.uniforms.uPlanarStrength = uniforms.strength;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vPlanarWorld;")
      .replace("#include <project_vertex>", "#include <project_vertex>\nvPlanarWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>
        varying vec3 vPlanarWorld;
        uniform sampler2D uPlanarMap;
        uniform mat4 uPlanarMatrix;
        uniform vec4 uPlanarPlane;
        uniform vec2 uPlanarStrength;`)
      .replace("#include <lights_fragment_end>", !road ? waterMirror : `
        #if defined( RE_IndirectSpecular )
        if (uPlanarStrength.y > 0.0) {
          vec4 planarClip = uPlanarMatrix * vec4(vPlanarWorld, 1.0);
          if (planarClip.w > 0.0) {
            vec2 planarUv = planarClip.xy / planarClip.w + (normal.xy - nonPerturbedNormal.xy) * 0.03;
            vec2 planarEdge = smoothstep(vec2(0.0), vec2(0.08), planarUv) * smoothstep(vec2(0.0), vec2(0.08), 1.0 - planarUv);
            float planarSpread = 0.001 + material.roughness * material.roughness * 0.05;
            vec4 planarSample = 0.25 * (
              texture2D(uPlanarMap, planarUv + vec2(planarSpread, planarSpread * 2.0))
              + texture2D(uPlanarMap, planarUv + vec2(-planarSpread, planarSpread * 0.7))
              + texture2D(uPlanarMap, planarUv + vec2(planarSpread * 0.6, -planarSpread * 0.8))
              + texture2D(uPlanarMap, planarUv + vec2(-planarSpread * 0.8, -planarSpread * 2.0)));
            float planarWeight = uPlanarStrength.y * planarEdge.x * planarEdge.y * planarSample.a
              * (1.0 - smoothstep(0.2, 0.6, material.roughness))
              * (1.0 - smoothstep(0.12, 0.5, abs(dot(vPlanarWorld, uPlanarPlane.xyz) + uPlanarPlane.w)))
              * (1.0 - smoothstep(45.0, 90.0, length(vViewPosition)));
            radiance = mix(radiance, min(planarSample.rgb / max(planarSample.a, 0.001), vec3(8.0)), planarWeight);
          }
        }
        #endif
        #include <lights_fragment_end>`);
  };
}

/** What the capture needs to know of the drive; the scene keeps one and rewrites it. */
export interface PlanarView {
  road: { at(s: number, out: RoadPoint): RoadPoint };
  underwater(x: number, z: number): boolean;
  bridge(p: RoadPoint): boolean;
  /** Narrows what is mirrored to what is near. */
  limit?(x: number, z: number, radius: number): void;
  s: number;
  car: THREE.Vector3;
  wet: number;
  /** Changes whenever the light or the scenery does. */
  signature: number;
}

const BIAS = new THREE.Matrix4().set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
const enableLight = (object: THREE.Object3D) => {
  if ((object as THREE.Light).isLight) object.layers.enable(REFLECTION_LAYER);
};

/** One mirrored, half-size view of the scene, for the wet road ahead or the water in sight. */
export class PlanarReflection {
  /** Pictures drawn so far, to tell those frames apart when measuring. */
  captures = 0;
  private readonly camera = new THREE.PerspectiveCamera();
  readonly reflectionFrustum = makeFrustum();
  private readonly reflectionMatrix = new THREE.Matrix4();
  /** Null where the device has no HDR target to draw into: there is then no mirror at all. */
  private readonly target: THREE.WebGLRenderTarget | null;
  private readonly schedule = new ReflectionSchedule(14);
  private readonly state = new Float64Array(14);
  private readonly roadPlane = new THREE.Plane();
  private readonly waterPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -WATER_Y);
  private readonly samples: RoadPoint[] = FOOTPRINT.map(() => ({ x: 0, y: 0, z: 0, heading: 0, curvature: 0, grade: 0 }));
  private readonly near: RoadPoint = { x: 0, y: 0, z: 0, heading: 0, curvature: 0, grade: 0 };
  private readonly eye = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly turn = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();
  private readonly middle = new THREE.Vector3();
  private readonly buffer = new THREE.Vector2();
  private readonly viewport = new THREE.Vector4();
  private readonly scissor = new THREE.Vector4();
  private readonly clear = new THREE.Color();
  private readonly lookedFrom = new THREE.Vector3(Infinity, 0, 0);
  private looks = 0;
  private water = false;

  constructor(private readonly renderer: THREE.WebGLRenderer, private readonly uniforms: PlanarUniforms, samples: number) {
    this.target = samples > 0 ? new THREE.WebGLRenderTarget(1, 1, {
      type: THREE.HalfFloatType,
      colorSpace: THREE.LinearSRGBColorSpace,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      resolveDepthBuffer: false,
      samples: Math.min(samples, 2),
    }) : null;
    this.camera.layers.set(REFLECTION_LAYER);
    uniforms.map.value = this.target?.texture ?? null;
  }

  private pendingReceiver: Receiver | null = null;
  private pendingConfidence = 0;
  private prepared = false;

  /** Stops showing the reflection, and forgets the picture. */
  off(): void {
    this.uniforms.strength.value.set(0, 0);
    this.schedule.reset();
    this.pendingReceiver = null;
    this.pendingConfidence = 0;
    this.prepared = false;
  }

  /** Computes the mirror frustum for culling without rendering. */
  prepare(camera: THREE.PerspectiveCamera, view: PlanarView): boolean {
    const target = this.target;
    if (!target) { this.pendingReceiver = null; this.pendingConfidence = 0; this.prepared = true; return false; }
    camera.updateMatrixWorld();
    camera.matrixWorld.decompose(this.eye, this.turn, this.scale);
    this.forward.set(0, 0, -1).applyQuaternion(this.turn);
    const confidence = view.wet > WET_ROAD ? this.fitRoad(view) : 0;
    const receiver = chooseReceiver(view.wet, confidence, confidence <= 0 && this.waterInView(view));
    this.pendingReceiver = receiver;
    this.pendingConfidence = confidence;
    this.prepared = true;
    if (!receiver) return false;
    const plane = receiver === "road" ? this.roadPlane : this.waterPlane;
    const mirror = mirrorCamera(plane, camera, this.camera);
    this.reflectionMatrix.multiplyMatrices(mirror.projectionMatrix, mirror.matrixWorldInverse);
    extractFrustumPlanes(this.reflectionMatrix.elements, this.reflectionFrustum);
    return true;
  }

  /**
   * Picks a mirror for this frame and redraws the picture if it is due. Under load (`throttled`)
   * there is none: an old picture would leave the moving car's reflection behind it.
   */
  update(scene: THREE.Scene, camera: THREE.PerspectiveCamera, view: PlanarView, throttled = false): void {
    if (throttled) {
      this.off();
      return;
    }
    if (!this.prepared) this.prepare(camera, view);
    this.prepared = false;
    const target = this.target;
    const receiver = this.pendingReceiver;
    const confidence = this.pendingConfidence;
    if (!target || !receiver) {
      this.off();
      return;
    }
    const size = this.renderer.getDrawingBufferSize(this.buffer);
    const width = Math.max(1, Math.floor(size.x / 2)), height = Math.max(1, Math.floor(size.y / 2));
    const s = this.state, car = view.car;
    s[0] = this.eye.x; s[1] = this.eye.y; s[2] = this.eye.z;
    s[3] = this.turn.x; s[4] = this.turn.y; s[5] = this.turn.z; s[6] = this.turn.w;
    s[7] = camera.fov; s[8] = car.x; s[9] = car.y; s[10] = car.z; s[11] = view.signature; s[12] = width; s[13] = height;
    if (this.schedule.due(receiver, s)) this.capture(target, scene, camera, view, receiver, width, height);
    const strength = receiver === "road" ? confidence * smoothstep(WET_ROAD, 0.75, view.wet) : 1;
    this.uniforms.strength.value.set(receiver === "water" ? strength : 0, receiver === "road" ? strength : 0);
  }

  dispose(): void {
    this.off();
    this.uniforms.map.value = null;
    this.target?.dispose();
  }

  private fitRoad(view: PlanarView): number {
    const near = view.road.at(view.s, this.near);
    // off the road, over it or under it: what is ahead of the car is not the road
    if (Math.hypot(view.car.x - near.x, view.car.z - near.z) > (near.halfWidth ?? 4.2) + 3 || Math.abs(view.car.y - near.y) > 1.8) return 0;
    for (let i = 0; i < FOOTPRINT.length; i++) {
      const p = view.road.at(view.s + FOOTPRINT[i], this.samples[i]);
      if (view.bridge(p)) return 0;
    }
    const confidence = fitRoadPlane(this.samples, this.roadPlane);
    const mid = this.samples[1];
    this.middle.set(mid.x, mid.y, mid.z);
    if (this.roadPlane.distanceToPoint(this.eye) < 0.3 || this.middle.sub(this.eye).dot(this.forward) < 0) return 0;
    return confidence;
  }

  private waterInView(view: PlanarView): boolean {
    if (this.eye.y < WATER_Y + 0.3) return false;
    if (this.looks-- > 0 && this.lookedFrom.distanceToSquared(this.eye) < 36) return this.water;
    this.looks = WATER_EVERY;
    this.lookedFrom.copy(this.eye);
    this.water = false;
    const heading = Math.atan2(this.forward.z, this.forward.x);
    for (let i = 0; i < WATER_DISTANCES.length && !this.water; i++) {
      for (let j = 0; j < WATER_ANGLES.length && !this.water; j++) {
        const angle = heading + WATER_ANGLES[j];
        this.water = view.underwater(this.eye.x + Math.cos(angle) * WATER_DISTANCES[i], this.eye.z + Math.sin(angle) * WATER_DISTANCES[i]);
      }
    }
    return this.water;
  }

  private capture(into: THREE.WebGLRenderTarget, scene: THREE.Scene, camera: THREE.PerspectiveCamera, view: PlanarView, receiver: Receiver, width: number, height: number): void {
    const renderer = this.renderer;
    const plane = receiver === "road" ? this.roadPlane : this.waterPlane;
    const mirror = mirrorCamera(plane, camera, this.camera);
    this.reflectionMatrix.multiplyMatrices(mirror.projectionMatrix, mirror.matrixWorldInverse);
    extractFrustumPlanes(this.reflectionMatrix.elements, this.reflectionFrustum);
    scene.traverse(enableLight);
    view.limit?.(this.eye.x, this.eye.z, REACH_M[receiver]);
    if (into.width !== width || into.height !== height) into.setSize(width, height);

    const target = renderer.getRenderTarget();
    renderer.getViewport(this.viewport);
    renderer.getScissor(this.scissor);
    const scissorTest = renderer.getScissorTest();
    renderer.getClearColor(this.clear);
    const clearAlpha = renderer.getClearAlpha();
    const autoClear = renderer.autoClear;
    const shadows = renderer.shadowMap.needsUpdate;
    let drawn = false;
    try {
      // the shadow maps are the main view's: drawing them again here would cost as much as the frame
      renderer.shadowMap.needsUpdate = false;
      renderer.autoClear = true;
      renderer.setClearColor(0x000000, 0);
      renderer.setRenderTarget(into);
      renderer.render(scene, mirror);
      drawn = true;
      this.captures++;
    } finally {
      renderer.shadowMap.needsUpdate = shadows;
      renderer.autoClear = autoClear;
      renderer.setClearColor(this.clear, clearAlpha);
      renderer.setViewport(this.viewport);
      renderer.setScissor(this.scissor);
      renderer.setScissorTest(scissorTest);
      renderer.setRenderTarget(target);
      if (!drawn) this.off();
    }
    this.uniforms.matrix.value.copy(BIAS).multiply(mirror.projectionMatrix).multiply(mirror.matrixWorldInverse);
    this.uniforms.plane.value.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
  }
}
