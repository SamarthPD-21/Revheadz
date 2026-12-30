import { bakeCar } from "./carCavity";
import { FrameTimings } from "./frameTimings";
import { GpuTimer } from "./gpuTimer";
import { ProgramWatch } from "./programWatch";
import { EnvWatch } from "./envWatch";
import { JourneyScenery } from "./journeyScenery";
import { ShadowDirty } from "../../lib/cruise/shadowDirty";
import { speedBlurAmount, windBuffet, type RoadFeedback } from "../../lib/cruise/roadFeel";
import type { AcousticSample } from "../../lib/cruise/acoustics";
import { headlampProjection } from "./carLighting";
import { airScatter } from "../../lib/cruise/scattering";
import { NEGLIGIBLE_MIST, fogDensity, fogMist, overlapDepth } from "../../lib/cruise/heightFog";
import { setMistAir } from "./altitudeFog";
import { BEAM_ANGLE, BEAM_DECAY, BEAM_PENUMBRA, BEAM_PROFILES, adaptGlare, headlightsOn, type Headlights, type Beam } from "../../lib/cruise/headlights";
import { NightRoad } from "./nightRoad";
import { DistantLights } from "./distantLights";
import * as THREE from "three";
import { drivingSeason, freshSnow, type Season } from "../../lib/cruise/seasons";
import { PostPipeline } from "./postPipeline";
import { PlanarReflection, REFLECTION_LAYER, type PlanarView } from "./planarReflection";
import { bridgeAt } from "../../lib/cruise/verge";
import { emissiveSignal } from "./emissiveBloom";
import { EFFECT_POLICIES, FeatureGovernor, FRAME_CEILING_MS, GPU_BUDGET_MS, type QualityFeatures, type Tier } from "../../lib/cruise/graphicsQuality";
import { easeHour, hourArc, HOURS_PER_S } from "../../lib/cruise/hourTransition";
import { FIXED_WEATHER, forecastCloud, forecastCycle, sampleWeather, type Forecast } from "../../lib/cruise/forecast";
import { mulberry32 } from "../../lib/cruise/noise";
import { CarBody, type Impact, type Place, type RoadWarning } from "../../lib/cruise/carBody";
import { createPose, type CarPose } from "../../lib/cruise/carPose";
import { GroundProbe } from "../../lib/cruise/ground";
import type { GripConditions } from "../../lib/cruise/grip";
import { chassisOf, type Aids } from "../../lib/cruise/handling";
import type { Bend } from "../../lib/cruise/laneAssist";
import type { RailResult } from "../../lib/cruise/railContact";
import { axleSpan, wheelSpots } from "../../lib/cruise/stance";
import { WATER_Y, type RoadPoint } from "../../lib/cruise/road";
import { ResolutionGovernor } from "../../lib/cruise/resolution";
import { Landscape } from "../../lib/cruise/terrain";
import type { VehicleConfig } from "../../lib/vehicles/types";
import { Atmosphere, environmentKey, sunElevation, type Weather } from "./atmosphere";
import { buildCar, type CarModel } from "./carModel";
import { fitBrakes } from "./carBrakes";
import { dressCar, setCarDetail } from "./carSurfaces";
import { CarLod } from "./carLod";
import { CAR_DETAIL, projectedPixels } from "../../lib/cruise/carDetail";
import { CarReflections } from "./carEnvironment";
import { Puffs } from "./particles";
import { World, type Range } from "./world";
import { shadowFilterForTier } from "./shadowFilter";
import { TyreContacts } from "./tyreContact";
import { SHADOW_VOLUMES, contactGrounding } from "../../lib/cruise/shadows";
import { ExhaustFlames, ExhaustSmoke, SkidMarks } from "./effects";
import { Smoke, surfaceSmokeLook, tyreSmokeAmount, tyreSmokeLook, tyreSmokeRate, type SmokeLook, type TyreState } from "./smoke";
import { SURFACE_TIERS, emission, grass as grassSurface, gravel as gravelSurface, materials, sand as sandSurface, snow as snowSurface, road as tarmac } from "../../lib/cruise/surfaceContact";

import { graphicsReport } from "./graphicsReport";
import { GraphicsDiagnostics } from "../../lib/cruise/graphicsDiagnostics";
import { makeViewMasks, extractFrustumPlanes } from "../../lib/cruise/visibility";
import { shadowFrustum } from "../../lib/cruise/shadowFrustum";
import { type CameraMode } from "./cameraMode";
import { CAMERA_ANGULAR_SPEED, CameraObstruction, FollowRig, CameraSpring, cameraClearFraction, cameraFloor, cameraShake, cameraSpeedFov, dampCritical, filmDuration, filmShot, orbitRecentering, type FilmShot, clampFollowPitch } from "../../lib/cruise/camera";
export { CAMERA_MODES, type CameraMode } from "./cameraMode";
export type { Place, RoadWarning, Weather };

export interface Graphics {
  /** Share of the screen's resolution to draw at, or "auto" to adapt it to hold the frame rate. */
  scale: "auto" | number;
  adaptiveResolution: boolean;
  range: Range;
  shadows: "off" | "on" | "high";
  toneMapping?: "neutral" | "aces";
  bloom: boolean;
  /** How wide the glow spreads; the narrowest where not given. */
  bloomTier?: QualityFeatures["bloom"];
  clouds: boolean;
  cloudTier?: QualityFeatures["clouds"];
  /** Field of view, degrees. */
  fov: number;
  shake?: boolean;
  motionBlur?: boolean;
  /** Relief and varied shine on the ground. */
  surfaceDetail?: boolean;
  /** A mirrored view in the water and the wet road ahead. */
  planarReflections?: boolean;
  /** "lighting" colours the lights and fog; "fused" also grades composed frames. */
  colorGrade?: QualityFeatures["colorGrade"];
  /** Sun shafts and headlight beams in the air. */
  volumetrics?: QualityFeatures["volumetrics"];
  tier?: Tier;
}

/** What the scene needs from the car and the driver each frame. */
export interface Drive {
  speedKmh: number;
  /** Travel backwards while the car remains pointed forward. */
  reverse?: boolean;
  /** Gas pedal, 0-1 (it uses up the driven wheels' grip). */
  throttle: number;
  /** Brake pedal, 0-1 (taillights, and grip). */
  brake: number;
  /** 0-1: how hard the driven wheels are spinning (smoke, dust, and less grip). */
  wheelspin: number;
  /** The brakes have locked the wheels (no ABS): they slide, and barely steer. */
  locked: boolean;
  /** The parking brake locks the rear axle. */
  handbrake?: boolean;
  /** -1 full left .. 1 full right; 0 lets the lane assist take it back to the lane. */
  steer: number;
  ignition: boolean;
  shiftImpulse?: number;
  gear?: number;
}

export interface Look {
  headlights?: Headlights;
  beam?: Beam;
  season?: Season;
  seasonCycle?: boolean;
  hour: number;
  hourCycle?: boolean;
  weather: Weather;
  camera: CameraMode;
}

const srgbColor = (r: number, g: number, b: number) => new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
const tmpV = new THREE.Vector3();
/** Tyre rubber on tarmac, and ruts torn into the ground. */
const RUBBER = srgbColor(0.03, 0.03, 0.035);
const SPARK = srgbColor(1, 0.75, 0.35);
const FUMES = srgbColor(0.62, 0.63, 0.66);
const SPRAY = srgbColor(0.86, 0.9, 0.95);
const MIST = srgbColor(0.72, 0.74, 0.78);
const surfaceColor = (hex: number) => new THREE.Color().setHex(hex, THREE.SRGBColorSpace);
const MARK_COLORS = materials.map((m) => (m === tarmac ? RUBBER : surfaceColor(m.mark)));
const GRIT_COLORS = materials.map((m) => surfaceColor(m.color));
const damp = (current: number, target: number, rate: number, dt: number) => current + (target - current) * (1 - Math.exp(-rate * dt));
const BOX = 26;
const wrapRain = (v: number) => ((v % BOX) + BOX) % BOX - BOX / 2;
/** An angle brought into -π..π (for turning the short way round). */
const wrapAngle = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * The cruise in 3D: an endless road through hills, forest, desert and mountains, a sky that
 * turns from day to night, and the car on it, seen from a choice of cameras. The simulation
 * only knows speed along the road; this places the car on the road from that, with the
 * lateral position, body roll and pitch worked out here.
 */
export class CruiseScene {
  readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(60, 1, 0.1, 9000);
  private readonly post: PostPipeline;
  private readonly planar: PlanarReflection;
  private readonly planarView: PlanarView;
  private planarAllowed = false;
  /** Set while the graphics card has no time to spare for the mirrored view. */
  private planarHeld = false;
  private planarGpuMs = 0;
  private readonly featureGovernor = new FeatureGovernor();
  private mirrorWetRoad = false;
  private readonly land: Landscape;
  private readonly world: World;
  readonly journeyScenery: JourneyScenery;
  readonly timings = new FrameTimings();
  readonly diagnostics = new GraphicsDiagnostics();
  private readonly shadowDirty = new ShadowDirty(40);
  private foliageLight: { sunDir: THREE.Vector3; sunColor: THREE.Color; sunIntensity: number; hemisphere: THREE.Color; ground: THREE.Color; night: number; rain: number } | null = null;
  private readonly shadowInputs = new Float64Array(40);
  private readonly viewMasks = makeViewMasks();
  private readonly _camDir = new THREE.Vector3();
  private readonly sunView = new THREE.OrthographicCamera();
  private readonly projView = new THREE.Matrix4();
  /** Set only with ?debug: asynchronous GPU frame timing, and renderer counters that survive composer passes. */
  gpuTimer: GpuTimer | null = null;
  programWatch: ProgramWatch | null = null;
  envWatch: EnvWatch | null = null;
  private watchFrame = 0;
  enableGpuProfiling(): void {
    this.programWatch = new ProgramWatch();
    this.envWatch = this.atmo.envWatch = new EnvWatch();
    this.gpuTimer ??= GpuTimer.create(this.renderer.getContext() as WebGL2RenderingContext);
    this.renderer.info.autoReset = false;
  }
  /** Buffer size, samples, shadow map, what the last frame ran and a scenery fingerprint, for comparing runs. */
  graphics() {
    this.diagnostics.enabled = this.timings.enabled;
    const targets = [this.post.composer.renderTarget1, this.post.composer.renderTarget2];
    return { ...graphicsReport(this.renderer, this.scene, targets, this.diagnostics, this.camera), ...this.post.lastFrame(), ...this.diagnostics.snapshot() };
  }
  /** Draw calls, triangles and live GPU resources for the last full frame. */
  counters() {
    const { render, memory, programs } = this.renderer.info;
    return { calls: render.calls, triangles: render.triangles, points: render.points, lines: render.lines, geometries: memory.geometries, textures: memory.textures, programs: programs?.length ?? 0, diagnostics: this.diagnostics.snapshot() };
  }
  private readonly atmo: Atmosphere;
  private car: CarModel;
  private readonly reflections = new CarReflections();
  private carLod: CarLod | null = null;
  private carDetail = CAR_DETAIL.medium;
  private readonly carRoot = new THREE.Group();
  private headlights: Headlights = "auto";
  private beam: Beam = "low";
  private readonly nightRoad: NightRoad;
  private readonly distantLights: DistantLights;
  private glare = 0;
  private readonly beamMaps = { low: headlampProjection("low"), high: headlampProjection("high") };
  private readonly beamLight = new THREE.SpotLight(0xfff1dc, 0, BEAM_PROFILES.low.reach, BEAM_ANGLE, BEAM_PENUMBRA, BEAM_DECAY);
  private beamOrigin: THREE.Vector3 | null = null;
  private contactShadow: THREE.Mesh | null = null;
  private tyreContacts: TyreContacts | null = null;
  private readonly rain: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly snow: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private snowCover = 0;
  private readonly rainSeeds: Float32Array;
  private readonly pt: RoadPoint = { x: 0, y: 0, z: 0, heading: 0, curvature: 0, grade: 0 };

  /** The car as it travels: where it is, how it stands on the ground, and how far along the road. */
  private readonly body: CarBody;
  /** The body's own pose, written over each step. */
  private bodyPose = createPose(0);
  /** The pose the model was last placed from: the camera and the lights go by this one. */
  private applied: CarPose = this.bodyPose;
  /** The weather and season as the car's tyres feel them, filled in afresh each time they are asked for. */
  private readonly gripConditions: GripConditions = { wet: 0, lightWet: 0, winter: false, snowCover: 0 };
  private readonly probe: GroundProbe;
  private readonly pivot = new THREE.Vector3();
  private flames!: ExhaustFlames;
  private readonly skids = new SkidMarks();
  private fineCavity = false;
  private surfaceTier = SURFACE_TIERS.medium;
  private gritDue = 0;
  private readonly surfaceLook: SmokeLook = { color: new THREE.Color(), opacity: 0, size: 0, life: 0 };
  private readonly rubberAt = new THREE.Vector3();
  private cameraRoof = 1.8;
  private readonly bonnetEye = new THREE.Vector3(1, 1.4, 0);
  private readonly rubberFwd = new THREE.Vector3();
  private readonly puffAt = new THREE.Vector3();
  private readonly turned = new THREE.Vector3();
  private formula: boolean;
  private readonly puffs = new Puffs(700);
  private readonly smoke = new Smoke();
  private readonly exhaustSmoke = new ExhaustSmoke();
  private readonly smokeLook: SmokeLook = { color: new THREE.Color(), opacity: 0, size: 0, life: 0 };
  private readonly tyre: TyreState = { slide: 0, spin: 0, locked: false, handbrake: false, brake: 0, speed: 0 };
  private readonly smokeWheel = { front: false, driven: false };
  private readonly smokeAt = new THREE.Vector3();
  private readonly smokeAway = new THREE.Vector3();
  private readonly smokeRand = mulberry32(131);
  /** The chase camera's own heading: it follows the way the car is travelling, a moment late. */
  private camYaw = 0;
  time = 0;
  private lookTime = 0;
  private previewHour = false;
  private pauseActive = false;
  private resumeFrame = false;
  private pauseMotion = false;
  private pauseAngle = 0;
  private pauseCamera: { position: THREE.Vector3; quaternion: THREE.Quaternion; up: THREE.Vector3; fov: number } | null = null;
  weather: Forecast = { ...FIXED_WEATHER.clear };
  /** Dragging the mouse turns the chase camera round the car; it drifts back when let go. */
  private orbit = { yaw: 0, pitch: 0, at: -10 };
  private cine: { pos: THREE.Vector3; until: number; shot: FilmShot } | null = null;
  private readonly cinePosition = new THREE.Vector3();
  private readonly cineState = { pos: this.cinePosition, until: 0, side: 1, shot: "trackside" as FilmShot };
  private readonly followRig = new FollowRig();
  private readonly followSpring = new CameraSpring();
  private readonly bonnetRoll = { value: 0, velocity: 0 };
  private readonly droneBank = { value: 0, velocity: 0 };
  private readonly gradeSpring = { value: 0, velocity: 0 };
  private readonly cameraRoad: RoadPoint = { x: 0, y: 0, z: 0, heading: 0, curvature: 0, grade: 0 };
  private readonly cameraAnchor = new THREE.Vector3();
  private readonly cameraHeight = this.solidCameraHeight.bind(this);
  private cameraArm = 1;
  private readonly obstruction = new CameraObstruction();
  private readonly previousCameraRotation = new THREE.Quaternion();
  private readonly cameraForward = new THREE.Vector3();
  private readonly cameraCarRotation = new THREE.Quaternion();
  private readonly previousCameraPosition = new THREE.Vector3();
  private readonly lookOffset = new THREE.Vector3();
  private readonly lookSpring = new CameraSpring();
  private shakeAllowed = true;
  /** The view the motion blur's history belongs to. */
  private blurCamera: CameraMode | null = null;
  private readonly rand = mulberry32(77);
  private lastHour = NaN;
  private lastWeather: Weather | null = null;
  private season: Season = "summer";
  private seasonStart: Season = "summer";
  private seasonAt = 0;
  private seasonCycle = false;
  private shownHour = 12.5;
  private requestedHour = NaN;
  private hourFrom = 12.5;
  private hourAt = 0;
  private readonly weatherCycle: ReturnType<typeof forecastCycle>;
  private environmentSearchAt = 0;
  private environmentFrameAt = 0;
  private environmentFrameBudget = 0;
  private environmentFrameCost = Infinity;
  private readonly camLook = new THREE.Vector3();
  private readonly cameraTarget = new THREE.Vector3();
  private readonly cameraPosition = new THREE.Vector3();
  private readonly lastCarPos = new THREE.Vector3();
  private quality = 1;
  private readonly resolution = new ResolutionGovernor();
  /** Field of view of the chase camera at a standstill, degrees. */
  private fovBase = 60;
  private dpr = 1;
  private size = { w: 1, h: 1 };
  private camMode: CameraMode = "chase";

  constructor(canvas: HTMLCanvasElement, cfg: VehicleConfig, seed: number) {
    this.weatherCycle = forecastCycle(seed);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    this.camera.userData.mainCamera = true;
    // the resolution governor needs real GPU timings in normal play, not only in ?debug
    this.gpuTimer = GpuTimer.create(this.renderer.getContext() as WebGL2RenderingContext);
    // Shader diagnostics can stall the driver on first use.
    this.renderer.debug.checkShaderErrors = process.env.NODE_ENV !== "production";
    this.renderer.toneMapping = THREE.NeutralToneMapping; // keeps the colours (AgX greyed the whole day out)
    this.renderer.toneMappingExposure = 1.1;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;

    this.land = new Landscape(seed);
    this.journeyScenery = new JourneyScenery(this.land);
    this.scene.add(this.journeyScenery.group);
    this.world = new World(this.land, this.renderer.capabilities.getMaxAnisotropy());
    this.probe = new GroundProbe(this.land);
    this.world.onRoadGrew = () => this.probe.reset();
    try {
      if (typeof Worker !== "undefined") this.world.useTileWorker(new Worker(new URL("../../lib/cruise/tile.worker.ts", import.meta.url)));
    } catch {
      // without a worker the main thread builds every tile, as it always has
    }
    this.atmo = new Atmosphere(this.renderer, seed);
    this.nightRoad = new NightRoad(this.land, this.world.cameraFade, this.world.roadReflection);
    this.scene.add(this.nightRoad.group);
    this.distantLights = new DistantLights(this.land);
    this.scene.add(this.distantLights.points);
    this.scene.add(this.world.group, this.atmo.group, this.atmo.sun, this.atmo.sun.target, this.atmo.moon, this.atmo.moon.target, this.atmo.hemi);

    this.car = buildCar(cfg);
    // the road is laid from 0: start well along it, so it runs out of sight behind too
    this.body = new CarBody(this.land, this.probe, this.world.barriers, chassisOf(cfg, this.car.length), this.car, 1500);
    this.world.progress = this.body.progress;
    this.formula = cfg.ui.silhouette === "formula";
    this.mountCar();
    this.pose();
    this.camYaw = this.applied.yaw;
    this.scene.add(this.skids.mesh);
    this.scene.add(this.carRoot);
    this.beamLight.map = this.beamMaps.low;
    this.beamLight.shadow.camera.near = 0.01;

    const n = 2400;
    this.rainSeeds = new Float32Array(n * 3);
    for (let i = 0; i < n * 3; i++) this.rainSeeds[i] = this.rand();
    const rg = new THREE.BufferGeometry();
    rg.setAttribute("position", new THREE.Float32BufferAttribute(new Float32Array(n * 6), 3));
    this.rain = new THREE.LineSegments(rg, new THREE.LineBasicMaterial({ color: 0xaab4c4, transparent: true, opacity: 0.22, depthWrite: false }));
    this.rain.frustumCulled = false;
    this.rain.visible = false;
    this.scene.add(this.rain);
    const snowMat = new THREE.PointsMaterial({ color: 0xeaf2ff, size: 0.085, transparent: true, opacity: 0.7, depthWrite: false });
    snowMat.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace("#include <color_fragment>", `#include <color_fragment>
        float edge = length(gl_PointCoord - vec2(0.5));
        diffuseColor.a *= 1.0 - smoothstep(0.15, 0.5, edge);`);
    };
    const snowGeometry = new THREE.BufferGeometry();
    snowGeometry.setAttribute("position", rg.getAttribute("position"));
    snowGeometry.setIndex(Array.from({ length: n }, (_, i) => i * 2));
    this.snow = new THREE.Points(snowGeometry, snowMat);
    this.snow.frustumCulled = false;
    this.snow.visible = false;
    this.scene.add(this.snow);
    this.scene.add(this.puffs.points);
    this.scene.add(this.smoke.mesh);

    this.post = new PostPipeline(this.renderer, this.scene, this.camera);
    this.post.setMovers(this.car.root, this.car.wheels);
    this.post.variants = (compile) => this.shaderVariants(compile);
    this.post.grade = this.atmo.grade;
    this.planar = new PlanarReflection(this.renderer, this.world.planar, this.post.samples);
    const hills = (x: number, z: number) => this.land.hills(x, z);
    const support = (x: number, z: number) => this.land.supportHeight(x, z);
    this.planarView = {
      road: this.land.road,
      underwater: (x, z) => hills(x, z) + support(x, z) < WATER_Y - 0.5,
      bridge: (p) => bridgeAt(p, hills, support),
      limit: (x, z, radius) => this.world.limitReflection(x, z, radius),
      s: 0,
      car: this.carRoot.position,
      wet: 0,
      signature: 0,
    };
    this.world.diagnostics = this.diagnostics;
    this.post.diagnostics = this.diagnostics;
    this.post.addCapture(() => this.atmo.renderClouds(this.camera));
    this.post.addCapture(() => this.reflect());
  }

  private syncReflectionMask(): void {
    if (!this.planarAllowed || this.planarHeld || this.featureGovernor.isLowered("planarReflections")) {
      this.planar.off();
      const src = this.viewMasks.main.planes;
      const dst = this.viewMasks.reflection.planes;
      for (let i = 0; i < 6; i++) { const p = src[i], q = dst[i]; q.nx = p.nx; q.ny = p.ny; q.nz = p.nz; q.d = p.d; }
      return;
    }
    const view = this.planarView;
    view.s = this.body.s;
    view.wet = this.mirrorWetRoad ? this.atmo.light.wet : 0;
    view.signature = this.world.shadowEpoch * 100 + this.shownHour;
    const active = this.planar.prepare(this.camera, view);
    const src = active ? this.planar.reflectionFrustum.planes : this.viewMasks.main.planes;
    const dst = this.viewMasks.reflection.planes;
    for (let i = 0; i < 6; i++) { const p = src[i], q = dst[i]; q.nx = p.nx; q.ny = p.ny; q.nz = p.nz; q.d = p.d; }
  }

  /** The mirrored view, drawn ahead of the frame that shows it. */
  private reflect(): void {
    const gpu = this.gpuTimer?.latest;
    if (gpu !== undefined && Number.isFinite(gpu)) {
      this.planarGpuMs += (gpu - this.planarGpuMs) * 0.05;
      if (this.planarGpuMs > FRAME_CEILING_MS) this.planarHeld = true;
      // leave room for the mirror itself, or bringing it back puts it straight out again
      else if (this.planarGpuMs < GPU_BUDGET_MS - EFFECT_POLICIES.planarReflections.costMs) this.planarHeld = false;
    }
    if (!this.planarAllowed) {
      this.planar.off();
      const src = this.viewMasks.main.planes;
      const dst = this.viewMasks.reflection.planes;
      for (let i = 0; i < 6; i++) { const p = src[i], q = dst[i]; q.nx = p.nx; q.ny = p.ny; q.nz = p.nz; q.d = p.d; }
      return;
    }
    const view = this.planarView;
    view.s = this.body.s;
    view.wet = this.mirrorWetRoad ? this.atmo.light.wet : 0;
    view.signature = this.world.shadowEpoch * 100 + this.shownHour;
    const throttled = this.planarHeld || this.featureGovernor.isLowered("planarReflections");
    this.world.holdRelief(true);
    this.planar.update(this.scene, this.camera, view, throttled);
    this.world.holdRelief(false);
    const src = throttled ? this.viewMasks.main.planes : this.planar.reflectionFrustum.planes;
    const dst = this.viewMasks.reflection.planes;
    for (let i = 0; i < 6; i++) { const p = src[i], q = dst[i]; q.nx = p.nx; q.ny = p.ny; q.nz = p.nz; q.d = p.d; }
  }

  /** Builds the world around the start (slow: do it behind a loading screen). */
  warmUp(look: Look): void {
    this.applyLook(look, true);
    this.world.warmUp(this.body.x, this.body.z, this.body.s);
    this.settle(look);
  }

  /**
   * The warm-up a slice at a time (about `budgetMs` each), so the loading screen keeps moving.
   * Returns how much is left to build; at 0 the car and camera are in place for the first frame.
   */
  warmStep(look: Look, budgetMs: number, first: boolean): number {
    this.diagnostics.enabled = this.timings.enabled;
    if (first) this.applyLook(look, true);
    const left = this.world.warmStep(this.body.x, this.body.z, this.body.s, budgetMs) + this.journeyScenery.update(this.body.s, budgetMs);
    if (left === 0) this.settle(look);
    return left;
  }

  /** Prepare reflections before the shader warm-up can time out. */
  async prepareLighting(): Promise<void> {
    await this.atmo.warmEnvironments(this.shownHour, this.lastWeather ?? "clear", this.scene);
  }

  /**
   * Compiles every shader the first frame needs without blocking (where the browser can), so
   * driving off doesn't start with a frozen second while the GPU programs are linked.
   */
  async precompile(draw = true): Promise<void> {
    const started = this.timings.start();
    await this.world.prepareTextures(this.renderer);
    const samples = this.world.shaderSamples();
    samples.group.position.copy(this.carRoot.position);
    this.scene.add(samples.group);
    // Warm both shader variants so dusk can switch lights without compiling mid-drive.
    const shown = this.beamLight.parent !== null;
    try {
      for (const on of [true, false]) {
        this.setBeamActive(on);
        // without parallel compiling the programs only link when first drawn: draw once now, while
        // the loading screen still covers it, rather than on the first frame you can drive
        await this.post.warm(draw, () => {
          // Depth materials are selected during a shadow pass.
          this.renderer.shadowMap.needsUpdate = true;
          this.atmo.warmFlare(this.scene, this.camera);
          this.renderer.shadowMap.needsUpdate = true;
          this.atmo.sun.shadow.needsUpdate = true;
        });
      }
    } catch {
      /* the first frame compiles them instead */
    } finally {
      this.setBeamActive(shown);
      if (draw) this.programWatch?.baseline(this.renderer.info.programs);
      this.scene.remove(samples.group);
      samples.dispose();
      this.timings.end("shaders", started);
    }
  }

  /** Both headlight states, with the scenery still to be streamed in, for a compile during the drive. */
  private shaderVariants(compile: () => void): void {
    const samples = this.world.shaderSamples();
    samples.group.position.copy(this.carRoot.position);
    this.scene.add(samples.group);
    const shown = this.beamLight.parent !== null;
    try {
      for (const on of [true, false]) {
        this.setBeamActive(on);
        compile();
      }
    } finally {
      this.setBeamActive(shown);
      this.scene.remove(samples.group);
      samples.dispose();
    }
  }

  private settle(look: Look) {
    this.place();
    this.camYaw = this.applied.yaw;
    this.placeCamera(0, look.camera, 0, true);
  }

  /** Where the car is now (to save, and come back to with `restore`). */
  get placeNow(): Place { return this.body.placeNow; }

  /** Puts the car back where it was (before `warmUp`). */
  restore(p: Place): void {
    this.body.restore(p);
    this.pose();
    this.camYaw = this.applied.yaw;
    this.world.progress = this.body.progress;
    this.skids?.clear?.();
    this.smoke?.clear?.();
    this.puffs?.clear?.();
    this.gritDue = 0;
  }

  /** Saved map tiles to use instead of building them. */
  primeTiles(tiles: Map<string, import("./world").TileData>): void {
    this.world.prime(tiles);
  }

  /** Tiles built since last asked, to keep for next time. */
  takeFreshTiles() {
    return this.world.takeFresh();
  }

  /** Back to the nearest bit of road, in the right-hand lane, pointing the way the road goes. */
  resetToRoad(): void {
    this.body.resetToRoad();
    this.showReset();
  }

  /** Stands the car where it was just put back on the road, with the camera straight behind it. */
  private showReset(): void {
    this.cine = null;
    this.post?.cut?.();
    this.skids?.clear?.();
    this.smoke?.clear?.();
    this.puffs?.clear?.();
    this.gritDue = 0;
    this.place();
    this.camYaw = this.applied.yaw;
    this.placeCamera(0, this.camMode, 0, true);
  }

  setCar(cfg: VehicleConfig): void {
    this.carRoot.clear();
    this.car.dispose();
    this.car = buildCar(cfg);
    this.body.chassis = chassisOf(cfg, this.car.length);
    this.body.size = this.car;
    this.formula = cfg.ui.silhouette === "formula";
    this.mountCar();
    this.pose();
  }

  /** Swaps in another model of the same car (an authored .glb once it has loaded), standing just as the last one did. */
  setCarModel(next: CarModel): void {
    this.car.root.removeFromParent();
    this.car.dispose();
    this.car = next;
    this.body.size = next;
    this.mountCar(true);
    this.pose();
  }

  private mountCar(keepPose = false) {
    this.carLod?.dispose();
    fitBrakes(this.car);
    bakeCar(this.car, this.fineCavity);
    // before the reflections take their copy of each material's hooks
    dressCar(this.car);
    setCarDetail(this.carDetail);
    const inner = this.car.root;
    this.tyreContacts?.dispose();
    this.tyreContacts = new TyreContacts(this.car);
    inner.position.x = -this.car.length / 2; // the car's middle sits on the road point
    this.carRoot.add(inner);
    this.body.fitWheels(wheelSpots(this.car.wheels, this.car.length), this.formula, keepPose);
    this.bodyPose = createPose(this.car.wheels.length);
    this.carRoot.updateWorldMatrix(true, true);
    const inverse = this.carRoot.matrixWorld.clone().invert();
    const bounds = new THREE.Box3();
    const part = new THREE.Box3();
    const matrix = new THREE.Matrix4();
    inner.traverse((node) => {
      node.layers.enable(REFLECTION_LAYER);
      if (!(node instanceof THREE.Mesh)) return;
      node.geometry.computeBoundingBox();
      matrix.multiplyMatrices(inverse, node.matrixWorld);
      part.copy(node.geometry.boundingBox!).applyMatrix4(matrix);
      bounds.union(part);
    });
    this.cameraRoof = Math.max(0.7, bounds.max.y);
    const nose = bounds.max.x - (bounds.max.x - bounds.min.x) * 0.28;
    const ray = new THREE.Raycaster();
    const origin = new THREE.Vector3(nose, bounds.max.y + 1, 0).applyMatrix4(this.carRoot.matrixWorld);
    const down = new THREE.Vector3(0, -1, 0).transformDirection(this.carRoot.matrixWorld);
    ray.set(origin, down);
    const hit = ray.intersectObject(inner, true)[0];
    const bonnet = hit ? hit.point.clone().applyMatrix4(inverse).y : bounds.max.y * 0.7;
    this.bonnetEye.set(nose, bonnet + 0.36, 0);
    this.carLod = new CarLod(this.car);
    this.post?.setMovers?.(this.car.root, this.car.wheels);
    // before the reflections take their copy of each material's hooks
    for (const lamp of [this.car.head, this.car.tail, ...(this.car.reverseLenses ?? [])]) if (lamp) emissiveSignal(lamp);
    this.reflections.attach(inner);
    this.flames?.dispose();
    this.flames = new ExhaustFlames(this.car.exhausts);
    this.car.body.add(this.flames.group);
    const lamps = this.car.headlights;
    this.beamOrigin = lamps.length
      ? lamps.reduce((sum, lamp) => sum.add(lamp), new THREE.Vector3()).divideScalar(lamps.length)
      : null;
    this.contactShadow = this.car.root.getObjectByName("contact-shadow") as THREE.Mesh | null;
  }

  /** Fire from the exhaust: a backfire's bang, an overrun pop, a hard upshift's crack. */
  burst(kind: "bang" | "pop" | "crack"): void {
    this.flames.burst(kind);
    this.exhaustSmoke.pop(kind);
  }

  resize(w: number, h: number, dpr: number): void {
    this.size = { w, h };
    this.dpr = dpr;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.applySize();
  }

  private applySize() {
    this.post.resize(this.size.w, this.size.h, Math.min(2, this.dpr * this.quality));
  }

  /** The graphics settings: resolution, how far out the world is built, shadows, glow, clouds, field of view. */
  setGraphics(g: Graphics): void {
    // a chosen percentage is drawn as chosen; only Auto trades sharpness for frame rate
    this.resolution.configure(g.scale === "auto" ? 1 : g.scale, g.scale === "auto" && g.adaptiveResolution);
    if (this.quality !== this.resolution.scale) {
      this.quality = this.resolution.scale;
      this.applySize();
    }
    this.world.setRange(g.range, g.tier);
    this.world.setSurfaceDetail(g.surfaceDetail ?? true);
    this.atmo.setQuality(g.shadows, g.clouds, g.cloudTier);
    this.atmo.grading = g.colorGrade !== "off";
    this.world.setShadowFilter?.(shadowFilterForTier(g.tier ?? "medium", g.shadows));
    // with shadows off nothing casts, so the plant batches are left as they are
    if (g.shadows !== "off") this.world.setShadowCasterDistance?.(SHADOW_VOLUMES[g.shadows]?.casterDistance ?? 40);
    this.fovBase = g.fov;
    this.shakeAllowed = g.shake ?? true;
    this.planarAllowed = g.planarReflections ?? false;
    this.mirrorWetRoad = g.tier === "ultra";
    this.post.configure(g);
    // the tone operator may have changed, and a settled sky would not otherwise redo the exposure
    this.atmo.setGlare(this.glare);
    const tier = g.tier ?? "medium";
    const fine = tier === "high" || tier === "ultra";
    if (fine !== this.fineCavity) {
      this.fineCavity = fine;
      if (this.car) bakeCar(this.car, fine);
    }
    this.carDetail = CAR_DETAIL[tier];
    setCarDetail(this.carDetail);
    this.smoke?.setTier?.(tier);
    this.skids?.setTier?.(tier);
    this.surfaceTier = SURFACE_TIERS[tier];
    // the light is worked out again next frame (shadows and glow go with it)
    this.lastHour = NaN;
  }

  /** Uses the actual drawn-frame interval, before the simulation clamps a long step. */
  pace(frameMs: number, targetMs: number): void {
    this.environmentFrameAt = performance.now();
    this.environmentFrameBudget = frameMs <= targetMs * 1.1 ? targetMs : 0;
    this.featureGovernor.sample(this.gpuTimer?.latest ?? null, frameMs / 1000);
    const next = this.resolution.sample(frameMs, targetMs, this.gpuTimer?.latest ?? NaN);
    if (next === this.quality) return;
    this.quality = next;
    this.applySize();
  }

  /** The share of full resolution being drawn right now. */
  get renderScale(): number {
    return this.renderer.getPixelRatio() / this.dpr;
  }

  /** Turns the chase camera round the car (a mouse or finger drag, in pixels). */
  nudgeOrbit(dx: number, dy: number): void {
    if (this.pauseActive) return;
    // (kept within a turn either way, so letting go swings it back the short way round)
    this.orbit.yaw = wrapAngle(this.orbit.yaw + dx * 0.006);
    this.orbit.pitch = THREE.MathUtils.clamp(this.orbit.pitch + dy * 0.004, -0.25, 0.9);
    this.orbit.at = this.time;
  }

  /** Total distance driven, m (set to carry a trip on from an earlier visit). */
  get trip(): number { return this.body.distance; }
  set trip(m: number) { this.body.distance = m; }

  /** Where the car is, which way it points and how fast it's turning (see CarBody). */
  get x(): number { return this.body.x; }
  get z(): number { return this.body.z; }
  get yaw(): number { return this.body.yaw; }
  get r(): number { return this.body.motion.r; }
  /** Distance along the road of the nearest road point (where the world is laid out from), m. */
  get s(): number { return this.body.s; }
  /** Where across the road the lane assist steers for, and when the driver last steered. */
  get lane(): number { return this.body.lane; }
  get lastSteerAt(): number { return this.body.lastSteerAt; }
  /** What the driver should be told about which way they're going. */
  get warning(): RoadWarning { return this.body.warning; }

  /** Follows the autopilot's setting and whether the engine runs. */
  syncAutoSteer(setting: boolean, running: boolean): void {
    if (this.body.syncAutoSteer(setting, running)) this.showReset();
  }

  /** The autopilot takes the wheel (on) or hands it back. */
  setAutoSteer(on: boolean): void {
    if (this.body.setAutoSteer(on)) this.showReset();
  }

  /** How the car feels the road, for the simulation, the sounds and the controller (see CarBody). */
  get lateralAccel(): number { return this.body.lateralAccel; }
  get grade(): number { return this.body.grade; }
  get scrub(): number { return this.body.scrub; }
  get escActive(): boolean { return this.body.escActive; }
  get surface(): CarBody["surface"] { return this.body.surface; }
  get roadFeedback(): RoadFeedback { return this.body.roadFeedback; }
  get rumbleSurface(): boolean { return this.body.rumbleSurface; }
  get journeyOnRoad(): boolean { return this.body.journeyOnRoad; }
  get journeySmooth(): boolean { return this.body.journeySmooth; }
  /** What its tyres can put down, take on the brakes and grip, in the weather as it is now. */
  get traction(): number { return this.bodyInWeather().traction; }
  get brakeGrip(): number { return this.bodyInWeather().brakeGrip; }
  get gripInfo(): CarBody["gripInfo"] { return this.bodyInWeather().gripInfo; }
  /** Driver aids in use; null: the car's own. */
  get aids(): Aids | null { return this.body.aids; }
  set aids(aids: Aids | null) { this.body.aids = aids; }
  /** The car's own driver aids (ABS, traction and stability control). */
  get carAids(): Aids { return this.body.chassis.aids; }

  private readonly acousticSample: AcousticSample = { overhead: Infinity, wall: Infinity, passing: Infinity };

  get soundPlace(): AcousticSample {
    this.world.sampleAcoustics(this.body.x, this.body.y + 0.8, this.body.z, this.acousticSample);
    return this.acousticSample;
  }

  /** The road ahead, for a driver (or the autopilot) choosing a speed: tightest bend within `ahead` m. */
  bendAhead(ahead: number): Bend[] { return this.body.bendAhead(ahead); }

  get paused(): boolean {
    return this.pauseActive;
  }

  setPaused(paused: boolean, reducedMotion = false): void {
    this.pauseMotion = !reducedMotion;
    if (paused === this.pauseActive) return;
    this.pauseActive = paused;
    this.post?.cut?.();
    if (paused) {
      this.previewHour = false;
      this.pauseCamera = { position: this.camera.position.clone(), quaternion: this.camera.quaternion.clone(), up: this.camera.up.clone(), fov: this.camera.fov };
      this.pauseAngle = this.applied.yaw + 2.3;
    } else {
      const saved = this.pauseCamera;
      if (saved) {
        this.camera.position.copy(saved.position);
        this.camera.quaternion.copy(saved.quaternion);
        this.camera.up.copy(saved.up);
        this.camera.fov = saved.fov;
        this.camera.updateProjectionMatrix();
      }
      this.pauseCamera = null;
      this.resumeFrame = true;
    }
  }

  simulationDelta(dt: number): number {
    if (this.pauseActive) return 0;
    const limit = this.resumeFrame ? 1 / 60 : 0.1;
    this.resumeFrame = false;
    return Math.min(Math.max(dt, 0), limit);
  }

  /** Paused frames redraw the sun's shadow only when something that feeds it has changed. */
  private shadowStale(): boolean {
    const v = this.shadowInputs;
    const n = this.atmo.shadowInputs?.(v) ?? 0;
    const cam = this.camera.position;
    const car = this.carRoot;
    v[n] = cam.x; v[n + 1] = cam.y; v[n + 2] = cam.z;
    v[n + 3] = car.position.x; v[n + 4] = car.position.y; v[n + 5] = car.position.z;
    v[n + 6] = car.quaternion.x; v[n + 7] = car.quaternion.y; v[n + 8] = car.quaternion.z; v[n + 9] = car.quaternion.w;
    v[n + 10] = car.children[0]?.id ?? 0;
    v[n + 11] = this.world.shadowEpoch;
    v[n + 12] = this.time;
    // the car's level of detail changes which of its meshes cast
    const cover = this.carLod?.cover;
    v[n + 13] = cover ? (cover.detail > 0 ? 1 : 0) + (cover.full > 0 ? 2 : 0) : 0;
    return this.shadowDirty.changed(v);
  }

  private pushFoliageLight(): void {
    const { sun, hemi, light } = this.atmo;
    const l = this.foliageLight ?? (this.foliageLight = {
      sunDir: new THREE.Vector3(),
      sunColor: sun.color,
      sunIntensity: 0,
      hemisphere: hemi.color,
      ground: hemi.groundColor,
      night: 0,
      rain: 0,
    });
    // the sun sits beside the car it shadows, so its direction is measured from what it aims at
    l.sunDir.subVectors(sun.position, sun.target.position);
    l.sunColor = sun.color;
    l.sunIntensity = sun.intensity;
    l.hemisphere = hemi.color;
    l.ground = hemi.groundColor;
    l.night = light.night;
    l.rain = light.wet;
    this.world.setFoliageLighting(l);
  }

  /** A whole frame while paused: the car stands where it was left, with the camera circling it. */
  drawPaused(dt: number, drive: Drive, look: Look): void {
    if (look.hour !== this.requestedHour) this.previewHour = true;
    if (this.previewHour) this.lookTime += Math.min(Math.max(dt, 0), 0.1);
    this.applyLook(look, false);
    this.prewarmEnvironment(look, Math.min(Math.max(dt, 0), 0.1));
    if (this.pauseMotion) this.pauseAngle += Math.min(Math.max(dt, 0), 0.1) * 0.075;
    const car = this.carRoot.position;
    const radius = Math.max(7, this.car.length * 1.9);
    this.camera.position.set(car.x + Math.cos(this.pauseAngle) * radius, car.y + radius * 0.38, car.z + Math.sin(this.pauseAngle) * radius);
    this.camera.position.y = cameraFloor(this.camera.position.y, this.cameraHeight(this.camera.position.x, this.camera.position.z), WATER_Y);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(car.x, car.y + 0.65, car.z);
    this.camera.fov = this.fovBase;
    this.camera.updateProjectionMatrix();
    this.camera.getWorldDirection(tmpV);
    this.atmo.follow(this.camera.position, car, this.time, tmpV.x, tmpV.z);
    this.updateLights(drive);
    this.finalizeCamera();
    this.syncReflectionMask();
    this.updateCarDetail(Math.min(Math.max(dt, 0), 0.1));
    // the orbit can turn to particles that were out of view at the moment of pausing
    this.puffs.cull(this.viewMasks.main.planes, this.viewMasks.reflection.planes);
    this.smoke.cull(this.viewMasks.main.planes, this.viewMasks.reflection.planes);
    this.updateRain(this.weather.snow || this.weather.rain, Math.abs(drive.speedKmh) / 3.6, this.applied.yaw);
    this.diagnostics.enabled = this.timings.enabled;
    const worldAt = this.timings.start();
    this.world.setViewMask?.(this.viewMasks);
    this.camera.getWorldDirection(this._camDir);
    this.world.setCamera?.(this.camera.position.x, this.camera.position.y, this.camera.position.z, Math.atan2(this._camDir.z, this._camDir.x));
    this.world.update(this.camera.position.x, this.camera.position.z, this.body.s);
    this.timings.end("world", worldAt);
    if (this.timings.enabled) this.diagnostics.add("streamingMs", performance.now() - worldAt);
    this.pushFoliageLight();
    if (this.atmo.shadows !== "off" && this.shadowStale()) this.renderer.shadowMap.needsUpdate = true;
    this.post.render(0, 0);
    this.environmentFrameCost = performance.now() - this.environmentFrameAt;
  }

  /**
   * Starts a driving frame: moves the clocks on and brings the light, weather and snow up to them.
   * Returns the time to move the car and draw by. Then call `stepCar` and `draw`; a paused frame is
   * `drawPaused` alone.
   */
  beginFrame(dt: number, look: Look): number {
    dt = this.simulationDelta(dt);
    this.time += dt;
    this.lookTime += dt;
    this.applyLook(look, false);
    this.prewarmEnvironment(look, dt);
    this.snowCover = this.season === "winter" ? freshSnow(this.snowCover, this.weather.snow ?? 0, dt) : 0;
    this.world.setSnow(this.snowCover);
    return dt;
  }

  /** Moves the car on and puts its model where it now stands. */
  stepCar(dt: number, drive: Drive): void {
    this.body.distance += Math.abs(drive.speedKmh / 3.6) * dt;
    this.drive(drive, dt);
    this.pose();
  }

  /** Draws the world round the car as it stands, and all that moves with it: camera, lights, spray and marks. */
  draw(dt: number, drive: Drive, look: Look): void {
    const v = Math.abs(drive.speedKmh / 3.6);
    const heading = this.applied.yaw;
    this.diagnostics.enabled = this.timings.enabled;
    this.placeCamera(dt, look.camera, v, false);
    this.camera.getWorldDirection(tmpV);
    this.atmo.follow(this.camera.position, this.carRoot.position, this.time, tmpV.x, tmpV.z);
    this.updateLights(drive);
    this.updateNightAtmosphere(dt);
    this.finalizeCamera();
    this.syncReflectionMask();
    this.updateCarDetail(dt);
    const worldAt = this.timings.start();
    this.world.setViewMask?.(this.viewMasks);
    this.camera.getWorldDirection(this._camDir);
    this.world.setCamera?.(this.camera.position.x, this.camera.position.y, this.camera.position.z, Math.atan2(this._camDir.z, this._camDir.x));
    this.world.update(this.camera.position.x, this.camera.position.z, this.body.s);
    this.timings.end("world", worldAt);
    if (this.timings.enabled) this.diagnostics.add("streamingMs", performance.now() - worldAt);
    this.world.cameraFade.target.value.copy(this.carRoot.position);
    this.world.cameraFade.target.value.y += 0.8;
    if (this.shakeAllowed) this.camera.rotateX((drive.shiftImpulse ?? 0) * 0.004);
    this.updateRain(this.weather.snow || this.weather.rain, v, heading);
    this.world.animate(this.time, look.weather === "changing" ? this.weather.cloud * 0.3 + this.weather.rain * 0.7 : look.weather === "rain" ? 1 : look.weather === "fog" ? 0.25 : 0);
    this.pushFoliageLight();
    this.carRoot.updateMatrixWorld(true);
    this.kickUp(dt, v);
    this.smokeUp(dt, v, drive);
    this.flames.update(dt, this.time, Math.abs(v));
    this.skids.setTime(this.time);
    this.layRubber(v, drive);
    // (not with the rest of the car's step: the world, updated above, is laid out from the closed line as it was)
    this.body.followProgress(dt, v, (drive.reverse ? -1 : 1) * (drive.speedKmh < 0 ? -1 : 1));
    this.puffs.update(dt, 0.3 + 0.7 * (1 - this.atmo.light.night), this.size.h * this.renderer.getPixelRatio(), this.camera.fov, this.viewMasks.main.planes, this.viewMasks.reflection.planes);
    this.shadowDirty.reset();
    if (this.atmo.shadows !== "off") this.renderer.shadowMap.needsUpdate = true;
    if (look.camera !== this.blurCamera) {
      this.blurCamera = look.camera;
      this.post.cut?.();
    }
    const blur = speedBlurAmount(drive.speedKmh, look.camera === "chase" || look.camera === "far" || look.camera === "hood");
    const renderAt = this.timings.start();
    if (this.gpuTimer) { this.renderer.info.reset(); this.gpuTimer.begin(); }
    const mirrored = this.planar.captures;
    this.post.render(dt, blur);
    this.gpuTimer?.end(this.planar.captures !== mirrored);
    this.timings.drawnAt(this.renderScale);
    this.programWatch?.poll(this.renderer.info.programs, ++this.watchFrame);
    this.timings.end("render", renderAt);
    this.environmentFrameCost = performance.now() - this.environmentFrameAt;
  }

  /** Picks the car's level of detail from how large it is drawn. */
  private updateCarDetail(dt: number): void {
    if (!this.carLod) return;
    const distance = this.camera.position.distanceTo(this.carRoot.position);
    const pixels = projectedPixels(this.car.length, distance, this.camera.fov, this.size.h * this.renderer.getPixelRatio());
    this.carLod.update(pixels, dt, this.carDetail);
  }

  /** What the car's tyres are up against now. Reused: each call writes over the last one's. */
  private conditions(): GripConditions {
    const now = this.gripConditions;
    now.wet = this.weather.wet;
    now.lightWet = this.atmo.light.wet;
    now.winter = this.season === "winter";
    now.snowCover = this.snowCover;
    return now;
  }

  /** The car's body, its grip read in the weather as it is now rather than at its last step. */
  private bodyInWeather(): CarBody {
    this.body.conditions = this.conditions();
    return this.body;
  }

  /** Drives the car on (see CarBody), with sparks flying off any rail it runs into. */
  private drive(drive: Drive, dt: number) {
    const rail = this.body.step(dt, drive, this.conditions());
    if (rail) this.railSparks(rail);
  }

  private railSparks({ sparkX, sparkY, sparkZ, along, dirX, dirZ, sparks }: Readonly<RailResult>): void {
    for (let i = 0; i < sparks; i++) {
      this.puffs.emit(sparkX, sparkY, sparkZ, dirX * along * 0.4 + (this.rand() - 0.5) * 5, 1.5 + this.rand() * 3, dirZ * along * 0.4 + (this.rand() - 0.5) * 5, 0.25 + this.rand() * 0.3, 0.06, SPARK, 1);
    }
  }

  /**
   * The road round the car for the map: points every 10 m from a little behind to well ahead
   * (x, z, curvature, and which sides have a rail: bit 1 left, bit 2 right), and where the car
   * is and which way it's pointing.
   */
  private routeOut = { x: 0, z: 0, yaw: 0, pts: new Float32Array(0), count: 0, from: 0, s: 0 };

  /** The returned record and its `pts` are reused: only the first `count` points are valid, until the next call. */
  route(behind = 200, ahead = 1600): { x: number; z: number; yaw: number; pts: Float32Array; count: number; from: number; s: number } {
    const road = this.land.road;
    // (none of the closed road behind)
    const from = Math.max(0, this.body.s - behind, this.body.progress.boundary);
    const n = Math.floor((ahead + (this.body.s - from)) / 10) + 1;
    const out = this.routeOut;
    if (out.pts.length < n * 4) out.pts = new Float32Array(n * 4);
    const pts = out.pts;
    for (let i = 0; i < n; i++) {
      const sAt = from + i * 10;
      const p = road.at(sAt, this.pt);
      pts[i * 4] = p.x;
      pts[i * 4 + 1] = p.z;
      pts[i * 4 + 2] = p.curvature;
      pts[i * 4 + 3] = this.world.barriers.cell(Math.floor(sAt / 10));
    }
    out.x = this.body.x;
    out.z = this.body.z;
    out.yaw = this.body.yaw;
    out.count = n;
    out.from = from;
    out.s = this.body.s;
    return out;
  }

  /** The last knock against a rail since asked: the share of speed left, and how hard it was (m/s). */
  takeImpact(): Impact | null { return this.body.takeImpact(); }

  /** Puts the car straight down on the ground where it is, and shows it standing so. */
  private place(): void {
    this.body.stand(0);
    this.pose();
  }

  /** Shows the car as its body stands now. */
  private pose(): void {
    this.body.writePose(this.bodyPose);
    this.applyPose(this.bodyPose);
  }

  /** Places the model by a pose: on the road, leaning on its springs, its wheels down, steered and turned. */
  private applyPose(pose: CarPose): void {
    this.applied = pose;
    const { body, wheels } = this.car;
    const spots = this.body.wheelSpots;
    const bike = this.body.chassis.bike;
    this.carRoot.position.set(pose.x, pose.y, pose.z);
    this.carRoot.rotation.set(pose.tiltR + (bike ? pose.roll : 0), -pose.yaw, pose.tiltP, "YZX");
    // the body pitches and rolls about its middle, at about hub height, not about the road
    body.rotation.set((bike ? 0 : pose.roll) + pose.bumpRoll, 0, pose.pitch + pose.bumpPitch);
    const pivot = this.pivot.set(this.car.length / 2, this.car.wheelbaseMid + 0.12, 0);
    const turned = this.turned.copy(pivot).applyEuler(body.rotation);
    body.position.set(pivot.x - turned.x, pose.heave + pivot.y - turned.y, pivot.z - turned.z);
    const steering = Math.tan(pose.steer);
    const wheelbase = axleSpan(spots, this.body.chassis.wheelbase);
    for (let i = 0; i < wheels.length; i++) {
      const { node, rotor, restY, front: steers } = wheels[i];
      const wheel = pose.wheels[i];
      node.position.y = restY + wheel.drop;
      // The inside front tyre follows the tighter arc. Bikes use one steered front wheel.
      node.rotation.y = steers ? -Math.atan2(steering, 1 - spots[i].z * steering / wheelbase) : 0;
      rotor.rotation.z = -(wheel.turned % (Math.PI * 2));
      if (rotor.userData) rotor.userData.turned = wheel.turned;
    }
    this.tyreContacts?.update(this.body.contacts?.share, pose.wheels, this.body.airborne);
    const blob = this.contactShadow;
    if (blob) {
      const shares = this.body.contacts?.share;
      let load = shares?.length ? 0 : 1;
      for (let i = 0; i < (shares?.length ?? 0); i++) load += shares![i];
      let clearance = 0;
      const wheelsPose = pose.wheels;
      for (let i = 0; i < wheelsPose.length; i++) clearance += Math.max(0, wheelsPose[i].drop);
      clearance = wheelsPose.length ? clearance / wheelsPose.length : 0;
      const grounded = contactGrounding(load, clearance, this.body.airborne);
      const mat = blob.material as THREE.MeshBasicMaterial;
      // fainter and kept close to the body, so the tyres' own patches still read inside it
      mat.opacity = 0.18 + 0.42 * grounded;
      const spread = 1.12 - 0.12 * grounded;
      blob.scale.set(spread * 0.92, spread * 0.74, 1);
    }
  }

  /**
   * Tracks under any tyre that is sliding or spinning: black rubber on the road, ruts on loose
   * ground and lighter rolling tracks on sand and snow.
   */
  private layRubber(v: number, drive: Drive) {
    const contacts = this.body.contacts;
    const samples = contacts.surfaces;
    const loads = contacts.load;
    const spots = this.body.wheelSpots;
    const wheels = this.car.wheels;
    const airborne = this.body.airborne;
    const fwd = this.rubberFwd.set(Math.cos(this.applied.yaw), 0, Math.sin(this.applied.yaw));
    const at = this.rubberAt;
    const rearSlide = Math.max(0, this.body.slide - 0.25) / 0.75;
    const bike = this.body.chassis.bike;
    for (let i = 0; i < wheels.length; i++) {
      const w = wheels[i];
      const sample = samples && i < samples.length ? samples[i] : null;
      const footing = sample ? sample.footing : this.body.footing;
      const loaded = !airborne && !(loads && i < loads.length && loads[i] <= 0.5) && spots.length > i;
      if (!loaded || (footing && footing.depth > 0.05)) {
        this.skids.lift(i);
        continue;
      }
      const mat = sample ? sample.material : tarmac;
      const driven = w.front ? this.body.chassis.rearDrive < 1 : true;
      const locked = drive.locked && (!drive.handbrake || !w.front || drive.brake > 0);
      let amount = Math.max(locked ? 0.9 : 0, w.front ? rearSlide * 0.35 : rearSlide, driven ? Math.max(0, this.body.spin - 0.15) * 1.4 : 0);
      if (v < 0.5 && this.body.spin < 0.2) amount = 0;
      const rolling = mat === sandSurface || mat === snowSurface;
      if (rolling && v > 0.8) amount = Math.max(amount, 0.1 + Math.min(0.22, v / 42));
      amount = Math.min(1, amount * Math.sqrt(contacts.share[i] * wheels.length));
      w.node.getWorldPosition(at);
      at.y = footing ? footing.y : at.y - w.r;
      const color = MARK_COLORS[mat.id] ?? RUBBER;
      const width = (bike ? 0.12 : 0.22) * (mat === tarmac ? 1 : 0.85 + 0.3 * mat.rut);
      this.skids.lay(i, at, fwd, width, amount, color, mat.id, mat.track, mat.rut);
    }
  }

  /**
   * What the loaded tyres throw up: suspended dust, powder, spray or wet-road mist into the soft
   * smoke pool, and heavier ballistic grit into the particle pool on gravel, sand and snow.
   */
  private kickUp(dt: number, v: number) {
    const surface = this.body.surface;
    const contacts = this.body.contacts;
    const samples = contacts.surfaces;
    const loads = contacts.load;
    const wheels = this.car.wheels;
    if (surface.airborne || !samples || !samples.length) {
      this.gritDue = 0;
      return;
    }
    const tier = this.surfaceTier;
    const wet = this.weather.wet;
    const spin = this.body.spin;
    const slide = this.body.slide;
    const strength = Math.max(v / 18, spin, slide * 0.8);
    const fx = Math.cos(this.applied.yaw), fz = Math.sin(this.applied.yaw);
    const grade = this.body.grade;
    const gx = fx * grade, gz = fz * grade;
    const at = this.puffAt;
    const wheelsCount = Math.min(wheels.length, samples.length);
    for (let i = 0; i < wheelsCount; i++) {
      const w = wheels[i];
      if (loads[i] <= 0.5) continue;
      const load = Math.min(1.5, contacts.share[i] * wheelsCount) * (w.front ? 0.35 : 0.8);
      const sample = samples[i];
      const mat = sample.material;
      const footing = sample.footing;
      if (footing.depth > 0.05) {
        if (!(v > 1 || spin > 0.2)) continue;
        const rate = load * 1.5 * Math.max(v, spin * 20) * tier.dust * 0.55;
        const count = this.smoke.spendSurface(i, rate, dt);
        if (!count) continue;
        const look = surfaceSmokeLook(mat, wet, this.surfaceLook);
        w.node.getWorldPosition(at);
        const ground = footing.y + footing.depth;
        for (let k = 0; k < count; k++) {
          const r = this.rand;
          this.smoke.emit(
            at.x + (r() - 0.5) * 0.5, ground + 0.1 + r() * 0.2, at.z + (r() - 0.5) * 0.5,
            -fx * v * 0.16 + (r() - 0.5) * 2.4, 1.4 + r() * 2.4, -fz * v * 0.16 + (r() - 0.5) * 2.4,
            look.life * (0.7 + r() * 0.5), look.size * (0.8 + r() * 0.4), look.opacity * (0.6 + 0.4 * Math.min(1, v / 18)),
            look.color, ground, gx, gz,
          );
        }
        continue;
      }
      if (mat === tarmac) {
        if (!(this.atmo.light.wet > 0.05 && v > 12)) continue;
        const rate = load * 0.35 * v * tier.dust * Math.max(0.15, wet);
        const count = this.smoke.spendSurface(i, rate, dt);
        if (!count) continue;
        w.node.getWorldPosition(at);
        const ground = footing.y;
        for (let k = 0; k < count; k++) {
          const r = this.rand;
          this.smoke.emit(
            at.x + (r() - 0.5) * 0.4, ground + 0.12 + r() * 0.15, at.z + (r() - 0.5) * 0.4,
            -fx * v * 0.12 + (r() - 0.5) * 1.3, 0.5 + r() * 0.7, -fz * v * 0.12 + (r() - 0.5) * 1.3,
            0.8 * (0.7 + r() * 0.5), 0.9 * (0.8 + r() * 0.4), 0.16 * (0.6 + 0.4 * Math.min(1, v / 20)),
            MIST, ground, gx, gz,
          );
        }
        continue;
      }
      const plume = emission(load, false, footing.depth > 0 ? 1 : wet, mat);
      const active = v > 1.2 || spin > 0.15 || slide > 0.3;
      if (!active || plume <= 0) {
        this.gritDue *= 0.8;
        continue;
      }
      const coeff = mat === grassSurface ? 0.45 : mat === gravelSurface ? 0.35 : mat === sandSurface ? 0.9 : mat === snowSurface ? 0.6 : 0.9;
      const rate = coeff * (0.45 + Math.min(1.2, strength * 1.7)) * 30 * plume * tier.dust;
      const count = this.smoke.spendSurface(i, rate, dt);
      w.node.getWorldPosition(at);
      const ground = footing.y;
      if (count) {
        const look = surfaceSmokeLook(mat, wet, this.surfaceLook);
        const lift = mat === snowSurface ? 1.7 : mat === sandSurface ? 1.2 : mat === gravelSurface ? 0.8 : 1.1;
        for (let k = 0; k < count; k++) {
          const r = this.rand;
          this.smoke.emit(
            at.x + (r() - 0.5) * 0.4, ground + 0.1 + r() * 0.25, at.z + (r() - 0.5) * 0.4,
            -fx * v * 0.13 + (r() - 0.5) * 1.7, lift * (0.5 + r() * 0.7), -fz * v * 0.13 + (r() - 0.5) * 1.7,
            look.life * (0.7 + r() * 0.55), look.size * (0.75 + r() * 0.45),
            look.opacity * (0.55 + 0.45 * Math.min(1, strength)), look.color, ground, gx, gz,
          );
        }
      }
      const heavy = mat === gravelSurface || mat === sandSurface || mat === snowSurface;
      if (heavy && tier.grit > 0) {
        const gritRate = coeff * (0.4 + Math.min(1.5, strength * 2)) * 26 * plume * tier.grit;
        this.gritDue += gritRate * dt;
        if (this.gritDue > 12) this.gritDue = 12;
        const grain = (mat === gravelSurface ? 0.05 : mat === sandSurface ? 0.032 : 0.058) * tier.gritSize;
        const gritColor = GRIT_COLORS[mat.id] ?? SPRAY;
        const floor = ground;
        while (this.gritDue >= 1) {
          this.gritDue -= 1;
          const r = this.rand;
          this.puffs.emit(
            at.x + (r() - 0.5) * 0.35, ground + 0.06 + r() * 0.1, at.z + (r() - 0.5) * 0.35,
            -fx * v * 0.22 + (r() - 0.5) * 2.6, 1.4 + r() * 2.6 + strength,
            -fz * v * 0.22 + (r() - 0.5) * 2.6,
            0.45 + r() * 0.45, grain * (0.65 + r() * 0.7), gritColor, 0.85, 9.81, 0.32, floor, 0.12, 0.5,
          );
        }
      }
    }
  }

  /** Smoke off any loaded tyre slipping on the road, and from the exhausts. */
  private smokeUp(dt: number, v: number, drive: Drive): void {
    const travel = drive.reverse ? -1 : 1;
    const fx = Math.cos(this.applied.yaw), fz = Math.sin(this.applied.yaw);
    const grade = this.body.grade;
    const gx = fx * grade, gz = fz * grade;
    const rand = this.smokeRand;
    const at = this.smokeAt;
    const samples = this.body.contacts.surfaces;
    const loads = this.body.contacts.load;
    const airborne = this.body.airborne;
    if (!airborne && samples) {
      const tyre = this.tyre;
      tyre.slide = this.body.slide;
      tyre.spin = this.body.spin;
      tyre.locked = drive.locked;
      tyre.handbrake = Boolean(drive.handbrake);
      tyre.brake = drive.brake;
      tyre.speed = v;
      const look = tyreSmokeLook(Math.max(this.weather.wet, this.snowCover), this.smokeLook);
      const wheels = this.car.wheels;
      const count = Math.min(wheels.length, samples.length);
      for (let i = 0; i < count; i++) {
        const w = wheels[i];
        if (loads && i < loads.length && loads[i] <= 0.5) continue;
        const sample = samples[i];
        if (sample.footing.depth > 0.05 || sample.loose || sample.material !== tarmac) continue;
        const wheel = this.smokeWheel;
        wheel.front = w.front;
        wheel.driven = !w.front || this.body.chassis.rearDrive < 1;
        const amount = tyreSmokeAmount(wheel, tyre);
        const owed = this.smoke.spend(i, tyreSmokeRate(amount, v), dt);
        if (!owed) continue;
        w.node.getWorldPosition(at);
        const ground = at.y - w.r;
        const carried = v * travel * 0.3 - (wheel.driven ? tyre.spin * travel * 2.5 : 0);
        for (let k = 0; k < owed; k++) {
          const back = v * travel * dt * rand();
          this.smoke.emit(
            at.x - fx * back + (rand() - 0.5) * 0.3, ground + look.size * 0.3, at.z - fz * back + (rand() - 0.5) * 0.3,
            fx * carried + (rand() - 0.5) * 1.6, 0.3 + rand() * 0.8, fz * carried + (rand() - 0.5) * 1.6,
            look.life * (0.7 + rand() * 0.6), look.size * (0.8 + rand() * 0.4), look.opacity * (0.5 + 0.5 * amount), look.color,
            ground, gx, gz,
          );
        }
      }
    }
    const fumes = this.exhaustSmoke.update(dt, drive);
    if (fumes) {
      const exhausts = this.car.exhausts;
      const matrix = this.car.body.matrixWorld;
      const away = this.smokeAway;
      const carried = v * travel * 0.35;
      for (let i = 0; i < exhausts.length; i++) {
        const owed = this.smoke.spendExhaust(i, fumes / Math.max(dt, 1e-4), dt);
        if (!owed) continue;
        at.copy(exhausts[i].position).applyMatrix4(matrix);
        away.copy(exhausts[i].direction).transformDirection(matrix);
        for (let k = 0; k < owed; k++) {
          this.smoke.emit(
            at.x, at.y, at.z,
            away.x * 1.4 + fx * carried + (rand() - 0.5) * 0.3, away.y * 1.4 + 0.15, away.z * 1.4 + fz * carried + (rand() - 0.5) * 0.3,
            0.8 + rand() * 0.6, 0.12 + rand() * 0.08, this.exhaustSmoke.opacity, FUMES,
            this.carRoot.position.y, gx, gz,
          );
        }
      }
    }
    // a light breeze the way the clouds go, gusting a little
    const wind = 1.1 + 0.5 * Math.sin(this.time * 0.13);
    this.smoke.update(dt, wind * 0.93, wind * 0.36, this.viewMasks.main.planes, this.viewMasks.reflection.planes);
  }

  get sunElevation(): number { return this.atmo.light.elevation; }
  get night(): number { return this.atmo.light.night; }

  private setBeamActive(active: boolean): void {
    const beam = this.beamLight;
    if (active === (beam.parent === this.scene)) return;
    if (active) {
      this.scene.add(beam);
      this.scene.add(beam.target);
    } else {
      this.scene.remove(beam);
      this.scene.remove(beam.target);
    }
  }

  private updateNightAtmosphere(dt: number): void {
    const night = this.night;
    this.distantLights.update(this.body.s, night, this.journeyScenery.landmarks, this.size.h * this.renderer.getPixelRatio(), this.camera.fov);
    const glare = adaptGlare(this.glare, this.reflections.streetStrength.value, dt);
    if (glare !== this.glare) this.atmo.setGlare(glare);
    this.glare = glare;
  }

  private updateLights(drive: Drive) {
    const night = this.night;
    const dim = Math.max(night, this.atmo.light.wet * 0.6);
    const enabled = headlightsOn(this.headlights, this.atmo.light.elevation, this.weather, drive.ignition);
    this.car.tail.emissiveIntensity = this.formula
      ? (drive.ignition ? 0.05 + this.atmo.light.wet * 2.5 : 0.05)
      : (enabled ? 0.35 + dim * 1.4 : 0.05) + drive.brake * 3.2;
    const reverseLenses = this.car.reverseLenses;
    if (reverseLenses) {
      const power = drive.ignition && drive.reverse ? 2.8 : 0;
      for (let i = 0; i < reverseLenses.length; i++) reverseLenses[i].emissiveIntensity = power;
    }
    this.car.head.emissiveIntensity = enabled ? 0.6 + Math.max(0.4, dim) * 4 : 0.05;
    const lamp = this.beamOrigin;
    const projects = enabled && this.atmo.light.elevation <= 0 && lamp !== null;
    this.nightRoad.update(this.body.s, night, projects);
    const carPosition = this.carRoot.position;
    this.reflections.streetStrength.value = night > 0
      ? night * this.nightRoad.lampStrength(carPosition, this.reflections.streetDirection.value)
      : 0;
    const moon = (this.atmo as unknown as { moon?: THREE.DirectionalLight }).moon;
    this.reflections.moonStrength.value = night > 0 && moon && moon.intensity > 0.01
      ? Math.min(1, night * moon.intensity * 2.4)
      : 0;
    if (this.reflections.moonStrength.value > 0 && moon) {
      this.reflections.moonDirection.value.copy(moon.position).sub(moon.target.position).normalize();
    }
    this.world.roadReflection.updateTail(carPosition, this.applied.yaw, this.car.length,
      enabled && !this.formula ? night : 0, this.formula ? 0 : night * drive.brake);
    this.setBeamActive(projects);
    this.smoke.light(this.atmo.sun, this.atmo.hemi);
    if (!projects) this.smoke.lamps(this.beamLight.position, this.beamLight.target.position, this.beamLight.color, 0);
    const air = this.post.air;
    const shafts = this.atmo.shafts;
    air.sunDirection.copy(shafts.direction);
    air.sunColor.copy(shafts.color);
    air.sunStrength = shafts.strength;
    this.post.flare = this.atmo.lensFlare;
    this.updateMist(air);
    air.beamDensity = 0;
    if (!projects) {
      this.world.roadReflection.turnOff();
      return;
    }

    const beam = this.beamLight;
    const profile = BEAM_PROFILES[this.beam];
    beam.intensity = Math.max(0.45, dim) * profile.intensity;
    beam.distance = profile.reach;
    beam.map = this.beamMaps[this.beam];
    beam.position.copy(this.car.body.localToWorld(tmpV.set(lamp.x + 0.03, lamp.y, lamp.z)));
    // Follow chassis heading and grade while keeping the cutoff level across the road.
    const level = Math.cos(this.applied.tiltP);
    beam.target.position.copy(beam.position).add(tmpV.set(
      Math.cos(this.applied.yaw) * level, Math.sin(this.applied.tiltP), Math.sin(this.applied.yaw) * level,
    ));
    this.smoke.lamps(beam.position, beam.target.position, beam.color, this.beam === "high" ? 1.3 : 0.9);
    this.world.roadReflection.update(this.beamMaps[this.beam], this.beam, beam.position, beam.target.position, Math.max(0.45, dim));
    air.lampPosition.copy(beam.position);
    air.lampTarget.copy(beam.target.position);
    air.lampColor.copy(beam.color);
    air.lampMap = beam.map;
    air.lampPower = beam.intensity;
    air.beam = this.beam;
    // damp low air shows the beams a little even without rain or fog
    air.beamDensity = Math.max(airScatter(this.weather), 0.3 * air.mist);
    air.fogDensity = this.scene.fog instanceof THREE.FogExp2 ? this.scene.fog.density : 0;
  }

  /** The low mist for this frame, and the distance fog it takes over from. */
  private updateMist(air: PostPipeline["air"]): void {
    const terrain = this.world.fogField ?? null;
    air.terrain = terrain;
    const mist = terrain?.ready ? fogMist(this.weather, this.atmo.light.elevation, this.shownHour) : 0;
    air.mist = mist;
    // marched or laid on by the materials, the mist takes over its share of the near distance fog
    this.atmo.shareFog?.(this.scene, overlapDepth(mist));
    if (!this.post.marches && terrain?.ready && mist >= NEGLIGIBLE_MIST) {
      const ground = this.world.sampleFogTerrain(this.camera.position.x, this.camera.position.z);
      setMistAir(fogDensity(0, ground.concentration, mist), ground.groundY);
    } else setMistAir(0, 0);
    const fog = this.scene.fog;
    if (!(fog instanceof THREE.FogExp2)) return;
    air.mistColor.copy(fog.color).multiplyScalar(1.08);
    // warmer and brighter looking towards a sun that is up
    const day = THREE.MathUtils.smoothstep(this.atmo.light.elevation, -4, 8) * (1 - this.weather.cloud * 0.8);
    const sunColor = (this.atmo as unknown as { sun?: { color: THREE.Color } }).sun?.color;
    if (sunColor) air.mistSunColor.copy(air.mistColor).lerp(sunColor, 0.45 * day);
    else air.mistSunColor.copy(air.mistColor);
  }

  private applyLook(look: Look, force: boolean) {
    this.headlights = look.headlights ?? "auto";
    this.beam = look.beam ?? "low";
    const start = look.season ?? "summer";
    const cycle = look.seasonCycle ?? false;
    if (start !== this.seasonStart || cycle !== this.seasonCycle) {
      this.seasonStart = start;
      this.seasonCycle = cycle;
      this.seasonAt = this.time;
    }
    const season = drivingSeason(start, this.time - this.seasonAt, cycle);
    const seasonChanged = season !== this.season;
    if (seasonChanged) this.snowCover = 0;
    this.season = season;
    if (seasonChanged || force) this.world.setSeason(season);
    const now = this.lookTime;
    if (force || !Number.isFinite(this.requestedHour)) {
      this.shownHour = this.requestedHour = this.hourFrom = look.hour;
      this.hourAt = now - 2;
    } else if (look.hour !== this.requestedHour) {
      const tiny = Math.abs(hourArc(this.requestedHour, look.hour)) < 0.02;
      if (!tiny) {
        this.hourFrom = this.shownHour;
        this.hourAt = now;
      } else if (now - this.hourAt >= 2) {
        this.hourFrom = look.hour;
        this.hourAt = now - 2;
      }
      this.requestedHour = look.hour;
    }
    this.shownHour = easeHour(this.hourFrom, this.requestedHour, now - this.hourAt);
    if (!force && !seasonChanged && look.weather !== "changing" && this.shownHour === this.lastHour && look.weather === this.lastWeather) return;
    sampleWeather(look.weather, this.weatherCycle, this.time, season, this.weather);
    this.lastHour = this.shownHour;
    this.lastWeather = look.weather;
    this.atmo.set(this.shownHour, look.weather, this.scene, season, this.weather);
    const L = this.atmo.light;
    this.reflections.setLight(L.elevation, this.atmo.hemi.color, L.darkness);
    this.world.setLight(L.wet, L.fog, L.elevation);
    const glow = THREE.MathUtils.smoothstep(L.night, 0, 0.3);
    this.post.bloom.strength = (0.2 + L.night * 0.22) * Math.max(glow, L.wet);
  }

  private prewarmEnvironment(look: Look, dt: number): void {
    const currentKey = this.atmo.environmentKey;
    if (!Number.isFinite(currentKey)) return;
    const now = this.environmentFrameAt;
    const hourCycle = Boolean(look.hourCycle) && !this.pauseActive;
    const gpuMs = this.gpuTimer?.latest;
    const budget = this.environmentFrameBudget;
    const headroom = this.environmentFrameCost + 4 <= budget && (gpuMs === undefined || gpuMs <= budget * 0.65)
      && performance.now() - now <= budget * 0.25;
    if (this.atmo.refresh(this.scene, now, this.time, headroom) || !headroom) return;
    if (dt <= 0 || now < this.environmentSearchAt) return;
    const easing = this.lookTime - this.hourAt < 2;
    const timeAdvances = !this.pauseActive;
    if (!hourCycle && !easing && !(timeAdvances && (look.weather === "changing" || this.seasonCycle))) return;
    this.environmentSearchAt = now + 180;

    let time = this.time;
    let lookTime = this.lookTime;
    let requested = this.requestedHour;
    let from = this.hourFrom;
    let at = this.hourAt;
    for (let step = 1; step * dt <= 1.25 && step <= 220; step++) {
      if (timeAdvances) time += dt;
      if (timeAdvances || this.previewHour) lookTime += dt;
      if (hourCycle) {
        requested = (requested + dt * HOURS_PER_S) % 24;
        if (lookTime - at >= 2) {
          from = requested;
          at = lookTime - 2;
        }
      }
      const hour = easeHour(from, requested, lookTime - at);
      const season = drivingSeason(this.seasonStart, time - this.seasonAt, this.seasonCycle);
      const cloudy = look.weather === "changing" ? forecastCloud(time, this.weatherCycle.pace) : FIXED_WEATHER[look.weather].cloud;
      const elevation = sunElevation(hour, season);
      const key = environmentKey(elevation, look.weather, cloudy, season, hour, this.weather.rain,
        this.atmo.phase(time), this.atmo.cloudMode);
      if (key === currentKey) continue;
      if (step > 14 && !easing && !this.atmo.hasEnvironment(key)) {
        this.atmo.beginPrewarm(key, hour, elevation, cloudy, season, this.weather.rain, now + 1800);
      }
      return;
    }
  }

  private solidCameraHeight(x: number, z: number): number {
    return this.probe.cameraHeight(x, z);
  }

  private finalizeCamera(): void {
    this.camera.updateMatrixWorld(true);
    this.projView.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
    extractFrustumPlanes(this.projView.elements, this.viewMasks.main);
    // (a stand-in sky may have no sun: the empty frustum then culls nothing)
    if (this.atmo.sun) shadowFrustum(this.atmo.sun, this.sunView, this.viewMasks.shadow);
  }

  private placeCamera(dt: number, mode: CameraMode, v: number, snap: boolean) {
    const cam = this.camera;
    this.previousCameraRotation.copy(cam.quaternion);
    this.previousCameraPosition.copy(cam.position);
    const carPos = this.carRoot.position;
    if (carPos.distanceToSquared(this.lastCarPos) > Math.pow(Math.max(40, Math.abs(v) * dt * 4), 2)) snap = true;
    if (mode !== this.camMode) { this.camMode = mode; snap = true; }
    if (snap) {
      this.cine = null;
      this.orbit.yaw = this.orbit.pitch = 0;
      this.lastCarPos.copy(carPos);
      this.followSpring.reset();
    }
    if (orbitRecentering(this.time, this.orbit.at)) {
      this.orbit.yaw = damp(this.orbit.yaw, 0, 3, dt);
      this.orbit.pitch = damp(this.orbit.pitch, 0, 3, dt);
    }
    this.cameraAnchor.copy(carPos);
    this.cameraAnchor.y += Math.max(1.5, this.cameraRoof + 0.2);
    const road = this.land.road.at(this.body.s + Math.max(8, Math.abs(v) * 0.3), this.cameraRoad);
    const rig = this.followRig;
    const input = rig.input;
    input.x = carPos.x; input.y = carPos.y; input.z = carPos.z;
    input.yaw = this.applied.yaw;
    input.slip = mode === "hood" ? 0 : Math.atan2(this.body.motion.vy, v);
    input.speed = v; input.length = this.car.length; input.roof = this.cameraRoof;
    input.grade = this.body.offRoad ? Math.tan(this.applied.tiltP) : road.grade;
    input.turn = this.body.motion.r;
    input.aspect = cam.aspect; input.far = mode === "far";
    input.orbitYaw = this.orbit.yaw; input.orbitPitch = this.orbit.pitch;
    rig.step(dt, snap);
    this.camYaw = rig.heading.value;

    if (mode === "hood") {
      if (snap) {
        this.gradeSpring.value = this.applied.tiltP; this.gradeSpring.velocity = 0;
        this.bonnetRoll.value = this.applied.tiltR; this.bonnetRoll.velocity = 0;
      } else {
        dampCritical(this.gradeSpring, this.applied.tiltP, 5, dt);
        dampCritical(this.bonnetRoll, this.applied.tiltR, 4, dt);
      }
      const pitch = this.gradeSpring.value;
      const yaw = this.applied.yaw;
      const nose = this.bonnetEye.x;
      const height = this.bonnetEye.y * Math.cos(this.applied.tiltR);
      const across = this.bonnetEye.y * Math.sin(this.applied.tiltR);
      const along = Math.cos(this.applied.tiltP) * nose - Math.sin(this.applied.tiltP) * height;
      const eye = this.cameraPosition.set(carPos.x + Math.cos(yaw) * along - Math.sin(yaw) * across,
        carPos.y + Math.cos(this.applied.tiltP) * height + Math.sin(this.applied.tiltP) * nose,
        carPos.z + Math.sin(yaw) * along + Math.cos(yaw) * across);
      eye.y = cameraFloor(eye.y, this.cameraHeight(eye.x, eye.z), WATER_Y, 0.65);
      cam.position.copy(eye);
      const heading = this.camYaw + rig.orbitYaw.value;
      const elevation = THREE.MathUtils.clamp(pitch - rig.orbitPitch.value, -Math.PI / 6, 8 * Math.PI / 180);
      this.camLook.set(eye.x + Math.cos(heading) * Math.cos(elevation) * 40,
        eye.y + Math.sin(elevation) * 40, eye.z + Math.sin(heading) * Math.cos(elevation) * 40);
      cam.up.set(-Math.sin(yaw) * Math.sin(this.bonnetRoll.value), Math.cos(this.bonnetRoll.value), Math.cos(yaw) * Math.sin(this.bonnetRoll.value));
      cam.lookAt(this.camLook);
      this.finishCamera(dt, snap);
      cam.near = 0.025;
      cam.fov = this.fovBase + 8 + cameraSpeedFov(rig.speed.value * 80);
      cam.updateProjectionMatrix();
      this.lastCarPos.copy(carPos);
      return;
    }

    cam.near = 0.1;
    if (mode === "cinematic") {
      if (!this.cine || this.time >= this.cine.until) {
        const shot = filmShot(road.curvature, road.y - this.land.hills(road.x, road.z) > 12, this.rand());
        const duration = filmDuration(this.rand());
        const future = this.land.road.at(this.body.s + Math.max(12, Math.abs(v) * duration * 0.5), this.cameraRoad);
        const side = future.curvature > 0 ? -1 : 1;
        const offset = side * ((future.halfWidth ?? 4.2) + (shot === "helicopter" ? 20 : 4));
        const pos = this.cinePosition;
        if (this.body.offRoad) {
          pos.set(carPos.x + Math.cos(this.applied.yaw) * 30 - Math.sin(this.applied.yaw) * offset, carPos.y,
            carPos.z + Math.sin(this.applied.yaw) * 30 + Math.cos(this.applied.yaw) * offset);
        } else {
          pos.set(future.x - Math.sin(future.heading) * offset, future.y, future.z + Math.cos(future.heading) * offset);
        }
        if (shot === "helicopter") {
          pos.set(carPos.x - Math.sin(this.applied.yaw) * offset, carPos.y + 16, carPos.z + Math.cos(this.applied.yaw) * offset);
        } else if (shot === "orbit") {
          pos.set(carPos.x - Math.cos(this.applied.yaw + 0.6) * 18, carPos.y + 7, carPos.z - Math.sin(this.applied.yaw + 0.6) * 18);
        }
        pos.y = cameraFloor(pos.y, this.cameraHeight(pos.x, pos.z), WATER_Y, shot === "helicopter" ? 12 : shot === "low" ? 0.85 : 3);
        this.cineState.side = offset;
        this.cineState.until = this.time + duration;
        this.cineState.shot = shot;
        this.cine = this.cineState;
        cam.position.copy(pos);
        this.followSpring.reset();
        snap = true;
      }
      const cine = this.cine;
      const want = this.cameraPosition.copy(cine.pos);
      if (cine.shot === "helicopter") {
        want.set(carPos.x - Math.sin(this.camYaw) * this.cineState.side, carPos.y + 16,
          carPos.z + Math.cos(this.camYaw) * this.cineState.side);
        cine.pos.copy(want);
      } else if (cine.shot === "orbit") {
        const yaw = this.camYaw + 0.6 + (this.time - cine.until) * 0.08;
        want.set(carPos.x - Math.cos(yaw) * 18, carPos.y + 7, carPos.z - Math.sin(yaw) * 18);
      }
      want.y = cameraFloor(want.y, this.cameraHeight(want.x, want.z), WATER_Y);
      if (snap) cam.position.copy(want);
      else if (cine.shot === "helicopter" || cine.shot === "orbit") {
        cam.position.x += carPos.x - this.lastCarPos.x;
        cam.position.y += carPos.y - this.lastCarPos.y;
        cam.position.z += carPos.z - this.lastCarPos.z;
        this.followSpring.step(cam.position, want, 3, dt);
      }
      cam.position.y = cameraFloor(cam.position.y, this.cameraHeight(cam.position.x, cam.position.z), WATER_Y);
      const visible = cameraClearFraction(this.cameraAnchor, cam.position, this.cameraHeight);
      if (visible < 1) {
        cam.position.y += (1 - visible) * 18;
        this.clearCamera(cam.position, dt, snap, true);
      }
      this.camLook.copy(this.cameraAnchor);
      const heading = Math.atan2(this.camLook.z - cam.position.z, this.camLook.x - cam.position.x) + rig.orbitYaw.value;
      const distance = Math.hypot(this.camLook.x - cam.position.x, this.camLook.z - cam.position.z);
      this.camLook.x = cam.position.x + Math.cos(heading) * distance;
      this.camLook.z = cam.position.z + Math.sin(heading) * distance;
      this.camLook.y -= Math.tan(rig.orbitPitch.value) * distance;
      cam.up.set(0, 1, 0);
      this.frameCamera(cam.position, this.camLook);
      cam.lookAt(this.camLook);
      cam.fov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan((cine.shot === "helicopter" ? 18 : 12) / (2 * cam.position.distanceTo(carPos)))), 18, 65);
      cam.updateProjectionMatrix();
      this.lastCarPos.copy(carPos);
      return;
    }

    if (mode === "drone") {
      const back = 18 + rig.speed.value * 12;
      const up = 10 + rig.speed.value * 6;
      const yaw = this.camYaw + rig.orbitYaw.value;
      const pitch = Math.atan2(up, back) + rig.orbitPitch.value - rig.grade.value;
      const radius = Math.hypot(up, back);
      const want = this.cameraPosition.set(carPos.x - Math.cos(yaw) * Math.cos(pitch) * radius,
        carPos.y + Math.sin(pitch) * radius, carPos.z - Math.sin(yaw) * Math.cos(pitch) * radius);
      const crest = this.land.road.at(this.body.s + Math.max(20, Math.abs(v) * 0.7), this.cameraRoad);
      want.y = Math.max(want.y, crest.y + up * 0.8);
      want.y = cameraFloor(want.y, this.cameraHeight(want.x, want.z), WATER_Y, 2);
      this.clearCamera(want, dt, snap);
      if (snap) cam.position.copy(want);
      else this.followSpring.step(cam.position, want, 3, dt);
      this.clearCamera(cam.position, dt, snap, true);
      this.camLook.copy(this.cameraAnchor);
      if (snap) { this.droneBank.value = 0; this.droneBank.velocity = 0; }
      else dampCritical(this.droneBank, THREE.MathUtils.clamp(this.body.motion.r * 0.18, -0.08, 0.08), 2, dt);
      cam.up.set(-Math.sin(yaw) * Math.sin(this.droneBank.value), Math.cos(this.droneBank.value), Math.cos(yaw) * Math.sin(this.droneBank.value));
      this.frameCamera(cam.position, this.camLook);
      cam.lookAt(this.camLook);
      cam.fov = this.fovBase - 10 + cameraSpeedFov(rig.speed.value * 80) * 0.4;
    } else {
      const want = this.cameraPosition.copy(rig.position);
      clampFollowPitch(want, this.cameraAnchor);
      this.clearCamera(want, dt, snap);
      cam.position.copy(want);
      this.clearCamera(cam.position, dt, snap, true);
      this.camLook.copy(rig.target);
      const sightDistance = Math.hypot(cam.position.x - this.camLook.x, cam.position.z - this.camLook.z);
      this.camLook.y = Math.max(this.camLook.y, cam.position.y - sightDistance * Math.tan(25 * Math.PI / 180));
      cam.up.set(-Math.sin(this.camYaw) * Math.sin(rig.bank.value), Math.cos(rig.bank.value), Math.cos(this.camYaw) * Math.sin(rig.bank.value));
      this.frameCamera(cam.position, this.camLook);
      cam.lookAt(this.camLook);
      cam.fov = this.fovBase + cameraSpeedFov(rig.speed.value * 80);
    }
    this.finishCamera(dt, snap);
    cam.updateProjectionMatrix();
    this.lastCarPos.copy(carPos);
  }

  private finishCamera(dt: number, snap: boolean): void {
    if (this.camMode !== "hood") {
      this.cameraTarget.copy(this.camLook).sub(this.carRoot.position);
      if (snap) { this.lookOffset.copy(this.cameraTarget); this.lookSpring.reset(); }
      else this.lookSpring.step(this.lookOffset, this.cameraTarget, 10, dt);
      this.camLook.copy(this.carRoot.position).add(this.lookOffset);
      this.camera.lookAt(this.camLook);
    }
    if (this.camMode === "chase" || this.camMode === "far") {
      const amplitude = cameraShake(this.followRig.input.speed, false, this.shakeAllowed);
      const suspension = this.shakeAllowed ? THREE.MathUtils.clamp(this.applied.bumpPitch * 0.12, -0.002, 0.002) : 0;
      this.camera.rotateX(suspension + amplitude * Math.sin(this.time * 13.1));
      this.camera.rotateY(amplitude * 0.4 * Math.sin(this.time * 11.3 + 1.3));
    }
    if (this.shakeAllowed && (this.camMode === "chase" || this.camMode === "far" || this.camMode === "hood")) {
      const buffet = windBuffet(this.followRig.input.speed * 3.6, this.time);
      this.camera.rotateX(buffet);
      this.camera.rotateY(buffet * 0.45);
    }
    if (snap) this.body.jolt = 0;
    else this.body.jolt *= Math.exp(-12 * dt);
    if (this.shakeAllowed) this.camera.rotateX(this.body.jolt * 0.006 * Math.sin(this.time * 32));
    const desiredDistance = this.camera.position.distanceTo(this.camLook);
    if (!snap) {
      this.previousCameraRotation.rotateTowards(this.camera.quaternion, CAMERA_ANGULAR_SPEED * Math.max(0, dt));
      const angle = this.previousCameraRotation.angleTo(this.camera.quaternion);
      this.camera.quaternion.copy(this.previousCameraRotation);
      if (this.camMode !== "hood") {
        this.cameraTarget.copy(this.previousCameraPosition);
        if (this.camMode === "chase" || this.camMode === "far") this.cameraTarget.add(this.carRoot.position).sub(this.lastCarPos);
        const previousDistance = this.cameraTarget.distanceTo(this.camLook);
        const distance = THREE.MathUtils.clamp(desiredDistance, this.cameraArm >= 0.999 ? Math.max(0, previousDistance - 18 * dt) : 0, previousDistance + 18 * dt);
        if (angle > 1e-6 || Math.abs(distance - desiredDistance) > 1e-6) {
          this.camera.getWorldDirection(this.cameraForward);
          this.camera.position.copy(this.camLook).addScaledVector(this.cameraForward, -distance);
          if (this.cameraArm < 0.999) {
            const clear = cameraClearFraction(this.camLook, this.camera.position, this.cameraHeight, 0.65);
            this.camera.position.lerpVectors(this.camLook, this.camera.position, clear);
          }
          this.cameraCarRotation.copy(this.carRoot.quaternion).invert();
          this.cameraTarget.copy(this.camera.position).sub(this.carRoot.position).applyQuaternion(this.cameraCarRotation);
          const halfLength = this.car.length * 0.5, halfWidth = this.car.width * 0.5;
          if (Math.abs(this.cameraTarget.x) <= halfLength && Math.abs(this.cameraTarget.z) <= halfWidth && this.cameraTarget.y <= this.cameraRoof) {
            this.cameraPosition.copy(this.cameraForward).negate().applyQuaternion(this.cameraCarRotation);
            const dx = this.cameraPosition.x, dy = this.cameraPosition.y, dz = this.cameraPosition.z;
            const exitX = Math.abs(dx) > 1e-6 ? (Math.sign(dx) * halfLength - this.cameraTarget.x) / dx : Infinity;
            const exitZ = Math.abs(dz) > 1e-6 ? (Math.sign(dz) * halfWidth - this.cameraTarget.z) / dz : Infinity;
            const exitY = dy > 1e-6 ? (this.cameraRoof - this.cameraTarget.y) / dy : Infinity;
            this.camera.position.addScaledVector(this.cameraForward, -Math.max(0, Math.min(exitX, exitY, exitZ) + 0.15));
          }
          for (let attempt = 0; attempt < 12; attempt++) {
            const floor = cameraFloor(this.camera.position.y, this.cameraHeight(this.camera.position.x, this.camera.position.z), WATER_Y);
            if (floor <= this.camera.position.y + 1e-8) break;
            this.camera.position.addScaledVector(this.cameraForward, -Math.max(1, (floor - this.camera.position.y) / Math.max(0.05, -this.cameraForward.y)));
          }
          this.followSpring.reset();
        }
      }
    }
  }

  private frameCamera(position: THREE.Vector3, target: THREE.Vector3): void {
    const car = this.carRoot.position;
    const centreY = car.y + this.cameraRoof * 0.5;
    const dx = position.x - car.x, dz = position.z - car.z;
    const distance = Math.hypot(dx, dz);
    const floor = cameraFloor(position.y, this.cameraHeight(position.x, position.z), WATER_Y);
    if (distance < this.car.length * 1.3 || (this.camMode !== "cinematic" && floor - centreY > distance * 0.55) || centreY - floor > distance * 0.12) {
      let radius = Math.max(this.car.length * 2.2, distance);
      const heading = distance > 0.1 ? Math.atan2(dz, dx) : this.applied.yaw + Math.PI;
      let best = Infinity, bestX = position.x, bestY = floor, bestZ = position.z;
      for (let ring = 0; ring < 6; ring++, radius *= 1.6) {
        for (let i = 0; i < 16; i++) {
          const angle = heading + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * Math.PI / 8;
          const x = car.x + Math.cos(angle) * radius, z = car.z + Math.sin(angle) * radius;
          const y = cameraFloor(Math.max(centreY + 0.8, Math.min(position.y, centreY + radius * 0.5)), this.cameraHeight(x, z), WATER_Y);
          this.cameraTarget.set(x, y, z);
          const pitchExcess = Math.max(0, y - centreY - radius * 0.46);
          const blocked = pitchExcess === 0 && cameraClearFraction(this.cameraAnchor, this.cameraTarget, this.cameraHeight) < 1;
          const score = pitchExcess * 10000 + (blocked ? 1000 : 0) + ring * 16 + i;
          if (score < best) { best = score; bestX = x; bestY = y; bestZ = z; }
          if (score === ring * 16) break;
        }
        if (best < 1000) break;
      }
      position.set(bestX, bestY, bestZ);
      target.set(car.x, centreY, car.z);
    } else position.y = floor;
    const framingDistance = Math.hypot(position.x - car.x, position.z - car.z);
    if (this.camMode !== "cinematic") {
      const leadX = target.x - car.x, leadZ = target.z - car.z;
      const lead = Math.hypot(leadX, leadZ);
      const scale = Math.min(1, framingDistance * 0.12 / Math.max(0.001, lead));
      target.x = car.x + leadX * scale;
      target.z = car.z + leadZ * scale;
      target.y = Math.min(target.y, centreY + framingDistance * 0.12);
    }
    const horizontal = Math.hypot(position.x - target.x, position.z - target.z);
    target.y = THREE.MathUtils.clamp(target.y, position.y - horizontal * Math.tan(25 * Math.PI / 180), position.y + horizontal * 0.12);
  }

  private clearCamera(position: THREE.Vector3, dt: number, snap: boolean, final = false): void {
    const anchor = this.cameraAnchor;
    const fraction = cameraClearFraction(anchor, position, this.cameraHeight, final ? 0.45 : 1.1);
    if (final) {
      position.lerpVectors(anchor, position, fraction);
    } else {
      const length = anchor.distanceTo(position);
      this.cameraArm = length > 0 ? this.obstruction.step(fraction * length, length, dt, snap) / length : 1;
      position.lerpVectors(anchor, position, this.cameraArm);
    }
    const dx = position.x - this.carRoot.position.x;
    const dz = position.z - this.carRoot.position.z;
    const along = dx * Math.cos(this.applied.yaw) + dz * Math.sin(this.applied.yaw);
    const across = -dx * Math.sin(this.applied.yaw) + dz * Math.cos(this.applied.yaw);
    if (Math.abs(along) < this.car.length * 0.6 + 0.5 && Math.abs(across) < this.car.width * 0.5 + 0.5) {
      position.y = Math.max(position.y, this.carRoot.position.y + this.cameraRoof);
    }
    if (this.camMode === "chase" || this.camMode === "far") return;
    const floor = cameraFloor(position.y, this.cameraHeight(position.x, position.z), WATER_Y);
    if (floor > position.y) {
      position.y = floor;
      this.followSpring.velocity.y = Math.max(0, this.followSpring.velocity.y);
    }
  }

  private updateRain(intensity: number, v: number, heading: number) {
    const snow = this.season === "winter";
    this.rain.visible = intensity > 0 && !snow;
    this.snow.visible = intensity > 0 && snow;
    this.snow.material.opacity = 0.7 * intensity;
    this.rain.material.opacity = 0.22 * intensity;
    if (!intensity) return;
    const pos = this.rain.geometry.getAttribute("position") as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const c = this.camera.position;
    const n = this.rainSeeds.length / 3;
    const FALL = snow ? 1.2 : 14;
    // each drop has a fixed place in the world, wrapped into a box round the camera, so the
    // car drives through them; streaks slant back against its motion
    const fx = Math.cos(heading) * v * 0.025;
    const fz = Math.sin(heading) * v * 0.025;
    for (let i = 0; i < n; i++) {
      const phase = this.rainSeeds[i * 3 + 1] * Math.PI * 2;
      const px = c.x + wrapRain(this.rainSeeds[i * 3] * BOX - c.x + (snow ? Math.sin(this.time * 0.65 + phase) * 1.3 : 0));
      const pz = c.z + wrapRain(this.rainSeeds[i * 3 + 2] * BOX - c.z + (snow ? Math.cos(this.time * 0.45 + phase) * 0.8 : 0));
      const py = c.y - 6 + (1 - ((this.time * FALL) / BOX + this.rainSeeds[i * 3 + 1]) % 1) * BOX * 0.6;
      const k = i * 6;
      arr[k] = px; arr[k + 1] = py; arr[k + 2] = pz;
      arr[k + 3] = px + (snow ? 0 : fx * 0.6);
      arr[k + 4] = py + (snow ? 0 : 0.32);
      arr[k + 5] = pz + (snow ? 0 : fz * 0.6);
    }
    pos.needsUpdate = true;
  }

  dispose(): void {
    setMistAir(0, 0);
    this.tyreContacts?.dispose();
    this.carLod?.dispose();
    this.car.dispose();
    this.journeyScenery.dispose();
    this.world.dispose();
    this.atmo.dispose();
    this.nightRoad.dispose();
    this.distantLights.dispose();
    this.beamMaps.low.dispose();
    this.beamMaps.high.dispose();
    this.rain.geometry.dispose();
    this.rain.material.dispose();
    this.snow.geometry.dispose();
    this.snow.material.dispose();
    this.puffs.dispose();
    this.smoke.dispose();
    this.flames.dispose();
    this.skids.dispose();
    this.gpuTimer?.dispose();
    this.planar.dispose();
    this.post.dispose();
    this.renderer.dispose();
  }
}
