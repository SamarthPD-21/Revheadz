import { FrameTimings } from "./frameTimings";
import { GpuTimer } from "./gpuTimer";
import { ProgramWatch } from "./programWatch";
import { EnvWatch } from "./envWatch";
import { JourneyScenery } from "./journeyScenery";
import { ShadowDirty } from "../../lib/cruise/shadowDirty";
import { RoadFeedback, speedBlurAmount, windBuffet } from "../../lib/cruise/roadFeel";
import { bridgeAt } from "../../lib/cruise/verge";
import { speedBlurOutputPass } from "./speedBlur";
import type { AcousticSample } from "../../lib/cruise/acoustics";
import { headlampProjection } from "./carLighting";
import { BEAM_ANGLE, BEAM_DECAY, BEAM_PENUMBRA, BEAM_PROFILES, adaptGlare, headlightsOn, type Headlights, type Beam } from "../../lib/cruise/headlights";
import { NightRoad } from "./nightRoad";
import { DistantLights } from "./distantLights";
import * as THREE from "three";
import { drivingSeason, freshSnow, snowfallGrip, winterGrip, type Season } from "../../lib/cruise/seasons";
import { compileInSceneTarget, dropPostDepth, pinSceneTarget, setSceneSamples } from "./composerTargets";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { bumpContact, roughHeight, stepSpring } from "../../lib/cruise/suspension";
import { easeHour, hourArc, HOURS_PER_S } from "../../lib/cruise/hourTransition";
import { FIXED_WEATHER, forecastCloud, forecastPace, roadPuddle, weatherAt, wetGrip } from "../../lib/cruise/forecast";
import { mulberry32 } from "../../lib/cruise/noise";
import { GroundProbe, type Footing } from "../../lib/cruise/ground";
import { UNDERSTEER, brakeLimit, chassisOf, looseResistance, stepHandling, surfaceGrip, steerLock, tractionLimit, type Aids, type Chassis, type Motion } from "../../lib/cruise/handling";
import { barrierAt } from "../../lib/cruise/barriers";
import { ROAD_VERSION, LANE_OFFSET, roadHalfAt, WATER_Y, rightOf, type RoadPoint } from "../../lib/cruise/road";
import { ResolutionGovernor } from "../../lib/cruise/resolution";
import { Landscape } from "../../lib/cruise/terrain";
import type { VehicleConfig } from "../../lib/vehicles/types";
import { Atmosphere, environmentKey, sunElevation, type Weather } from "./atmosphere";
import { buildCar, type CarModel } from "./carModel";
import { CarReflections } from "./carEnvironment";
import { Puffs } from "./particles";
import { World, type Range } from "./world";
import { ExhaustFlames, SkidMarks } from "./effects";
import { KEEP_BEHIND, Progress, WrongWay } from "../../lib/cruise/progress";

import { graphicsReport } from "./graphicsReport";
import { type CameraMode } from "./cameraMode";
import { CAMERA_ANGULAR_SPEED, CameraObstruction, FollowRig, CameraSpring, cameraClearFraction, cameraFloor, cameraShake, cameraSpeedFov, dampCritical, filmDuration, filmShot, orbitRecentering, type FilmShot, clampFollowPitch } from "../../lib/cruise/camera";
export { CAMERA_MODES, type CameraMode } from "./cameraMode";
export type { Weather };

export interface Graphics {
  /** Share of the screen's resolution to draw at, or "auto" to adapt it to hold the frame rate. */
  scale: "auto" | number;
  adaptiveResolution: boolean;
  range: Range;
  shadows: "off" | "on" | "high";
  bloom: boolean;
  clouds: boolean;
  /** Field of view, degrees. */
  fov: number;
  shake?: boolean;
  motionBlur?: boolean;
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
}

/** Where the car is in its world: enough to come back to exactly the same place. */
export interface Place {
  roadVersion?: number;
  x: number;
  z: number;
  yaw: number;
  s: number;
  lane: number;
  /** The furthest along the road reached (the world behind it is closed). */
  reached?: number;
}

/** What to warn the driver about: heading back down the road, or nearing where it's closed. */
export type RoadWarning = "wrong-way" | "closed" | null;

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

const G = 9.81;
const srgbColor = (r: number, g: number, b: number) => new THREE.Color().setRGB(r, g, b, THREE.SRGBColorSpace);
const tmpV = new THREE.Vector3();
/** Tyre rubber on tarmac, and ruts torn into the ground. */
const RUBBER = srgbColor(0.03, 0.03, 0.035);
const RUT = srgbColor(0.16, 0.12, 0.08);
const SPARK = srgbColor(1, 0.75, 0.35);
const damp = (current: number, target: number, rate: number, dt: number) => current + (target - current) * (1 - Math.exp(-rate * dt));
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
  private readonly composer: EffectComposer;
  private readonly speedBlur = speedBlurOutputPass();
  private blurAllowed = false;
  readonly roadFeedback = new RoadFeedback();
  private readonly feelHills = (x: number, z: number) => this.land.hills(x, z);
  private readonly feelSupport = (x: number, z: number) => this.land.supportHeight(x, z);
  private readonly bloom: UnrealBloomPass;
  private readonly land: Landscape;
  private readonly world: World;
  readonly journeyScenery: JourneyScenery;
  readonly timings = new FrameTimings();
  private readonly shadowDirty = new ShadowDirty(24);
  private readonly shadowInputs = new Float64Array(24);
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
  /** Buffer size, samples, shadow map and a scenery fingerprint, for comparing runs. */
  graphics() {
    return graphicsReport(this.renderer, this.scene, [this.composer.renderTarget1, this.composer.renderTarget2]);
  }
  /** Draw calls, triangles and live GPU resources for the last full frame. */
  counters() {
    const { render, memory, programs } = this.renderer.info;
    return { calls: render.calls, triangles: render.triangles, points: render.points, lines: render.lines, geometries: memory.geometries, textures: memory.textures, programs: programs?.length ?? 0 };
  }
  private readonly atmo: Atmosphere;
  private car: CarModel;
  private readonly reflections = new CarReflections();
  private readonly carRoot = new THREE.Group();
  private headlights: Headlights = "auto";
  private beam: Beam = "low";
  private readonly nightRoad: NightRoad;
  private readonly distantLights: DistantLights;
  private glare = 0;
  private readonly beamMaps = { low: headlampProjection("low"), high: headlampProjection("high") };
  private readonly beamLight = new THREE.SpotLight(0xfff1dc, 0, BEAM_PROFILES.low.reach, BEAM_ANGLE, BEAM_PENUMBRA, BEAM_DECAY);
  private beamOrigin: THREE.Vector3 | null = null;
  private readonly rain: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly snow: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private snowCover = 0;
  private readonly rainSeeds: Float32Array;
  private readonly pt: RoadPoint = { x: 0, y: 0, z: 0, heading: 0, curvature: 0, grade: 0 };

  /** Distance along the road of the nearest road point (where the world is laid out from), m. */
  s: number;
  /** The autopilot is steering (along its lane); otherwise the driver steers, wherever they like. */
  private autoSteer = false;
  private autopilotSetting?: boolean;
  private autopilotRunning?: boolean;
  /** Up-and-down: the car's vertical speed (m/s) and whether its wheels have left the ground. */
  private carVy = 0;
  private airborne = false;
  /** After glancing off a rail: the heading the car is easing round to, and for how long more. */
  private glance: { yaw: number; t: number } | null = null;
  private readonly probe: GroundProbe;
  /** The car: where it is, which way it points, and how it's moving in its own frame. */
  private fx = 0;
  private fz = 0;
  private yaw = 0;
  private readonly motion: Motion = { vy: 0, r: 0, delta: 0 };
  private readonly pivot = new THREE.Vector3();
  private flames!: ExhaustFlames;
  private readonly skids = new SkidMarks();
  private readonly rubberAt = new THREE.Vector3();
  /** The car's offset across the road last step (to tell which way it crossed a rail line). */
  private lastD = NaN;
  private readonly railFooting = { y: 0, road: false, s: 0, d: 0, dry: 0, depth: 0 };
  private cameraRoof = 1.8;
  private readonly bonnetEye = new THREE.Vector3(1, 1.4, 0);
  private readonly aheadBends: { curvature: number; at: number }[] = [];
  private readonly railPosition: [number, number] = [0, 0];
  private impact: { share: number; strength: number } | null = null;
  /** How far along the road the car has got: the world behind that is closed. */
  private progress!: Progress;
  private readonly wrongWay = new WrongWay();
  /** What the driver should be told about which way they're going. */
  warning: RoadWarning = null;
  /** A knock's jolt through the camera, 0-1, dying away. */
  private jolt = 0;
  private readonly rubberFwd = new THREE.Vector3();
  private readonly puffFwd = new THREE.Vector3();
  private readonly puffAt = new THREE.Vector3();
  private readonly turned = new THREE.Vector3();
  /** Driver aids in use; null: the car's own. */
  aids: Aids | null = null;
  private chassis: Chassis;
  private formula: boolean;
  /** How hard the tyres are sliding, 0-1. */
  private slide = 0;
  /** How hard the driven wheels are spinning, 0-1 (from the simulation). */
  private spin = 0;
  private carY = 0;
  private tiltP = 0;
  private tiltR = 0;
  private footing: Footing | null = null;
  /** Where across the road the lane assist steers for (+ right of the centre line). */
  private lane = LANE_OFFSET;
  private readonly puffs = new Puffs(700);
  private puffDue = 0;
  private blocked = false;
  private lastSteerAt = -10;
  /** The chase camera's own heading: it follows the way the car is travelling, a moment late. */
  private camYaw = 0;
  private accelSm = 0;
  private prevV = 0;
  private pitch = 0;
  private pitchVel = 0;
  private readonly heave = { value: 0, velocity: 0 };
  private readonly bumpPitch = { value: 0, velocity: 0 };
  private readonly bumpRoll = { value: 0, velocity: 0 };
  private roll = 0;
  private distance = 0;
  private time = 0;
  private lookTime = 0;
  private previewHour = false;
  private pauseActive = false;
  private resumeFrame = false;
  private pauseMotion = false;
  private pauseAngle = 0;
  private pauseCamera: { position: THREE.Vector3; quaternion: THREE.Quaternion; up: THREE.Vector3; fov: number } | null = null;
  weather = weatherAt("changing", 1, 0);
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
  private readonly weatherPace: number;
  private environmentSearchAt = 0;
  private prewarmFrom = NaN;
  private prewarmHourAt = NaN;
  private hourJumpAt = NaN;
  private prewarmSeasonAt = NaN;
  private prewarmHourCycle = false;
  private prewarmPaused = false;
  private environmentFrameAt = 0;
  private environmentFrameBudget = 0;
  private environmentFrameCost = Infinity;
  private readonly camLook = new THREE.Vector3();
  private readonly cameraTarget = new THREE.Vector3();
  private readonly cameraPosition = new THREE.Vector3();
  private readonly lastCarPos = new THREE.Vector3();
  private quality = 1;
  private readonly resolution = new ResolutionGovernor();
  /** Bloom only earns its cost at night and in the wet. */
  private bloomOn = false;
  /** Glow round lights at night and in the wet. */
  private bloomAllowed = true;
  /** Field of view of the chase camera at a standstill, degrees. */
  private fovBase = 60;
  private dpr = 1;
  private size = { w: 1, h: 1 };
  private camMode: CameraMode = "chase";

  constructor(canvas: HTMLCanvasElement, cfg: VehicleConfig, private readonly seed: number) {
    this.weatherPace = forecastPace(seed);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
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

    this.s = 1500; // the road is laid from 0: start well along it, so it runs out of sight behind too
    this.car = buildCar(cfg);
    this.chassis = chassisOf(cfg, this.car.length);
    this.formula = cfg.ui.silhouette === "formula";
    this.mountCar();
    this.scene.add(this.skids.mesh);
    this.putOnRoad(this.s, LANE_OFFSET);
    this.progress = new Progress(this.land.road, this.s);
    this.world.progress = this.progress;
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

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.35, 0.55, 0.92);
    dropPostDepth(this.composer, this.bloom);
    this.composer.addPass(this.bloom);
    this.composer.addPass(this.speedBlur);
  }

  /** Builds the world around the start (slow: do it behind a loading screen). */
  warmUp(look: Look): void {
    this.applyLook(look, true);
    this.world.warmUp(this.fx, this.fz, this.s);
    this.settle(look);
  }

  /**
   * The warm-up a slice at a time (about `budgetMs` each), so the loading screen keeps moving.
   * Returns how much is left to build; at 0 the car and camera are in place for the first frame.
   */
  warmStep(look: Look, budgetMs: number, first: boolean): number {
    if (first) this.applyLook(look, true);
    const left = this.world.warmStep(this.fx, this.fz, this.s, budgetMs) + this.journeyScenery.update(this.s, budgetMs);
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
        await compileInSceneTarget(this.renderer, this.composer, this.scene, this.camera);
        if (!draw) continue;
        // without parallel compiling the programs only link when first drawn: draw once now, while
        // the loading screen still covers it, rather than on the first frame you can drive
        // Depth materials are selected during a shadow pass.
        this.renderer.shadowMap.needsUpdate = true;
        this.atmo.warmFlare(this.scene, this.camera);
        pinSceneTarget(this.composer);
        this.renderer.shadowMap.needsUpdate = true;
        this.atmo.sun.shadow.needsUpdate = true;
        this.composer.render(0);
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

  private settle(look: Look) {
    this.place(0);
    this.camYaw = this.yaw;
    this.placeCamera(0, look.camera, 0, true);
  }

  /** Where the car is now (to save, and come back to with `restore`). */
  get placeNow(): Place {
    return { roadVersion: ROAD_VERSION, x: this.fx, z: this.fz, yaw: this.yaw, s: this.s, lane: this.lane, reached: this.progress.reached };
  }

  /** Puts the car back where it was (before `warmUp`). */
  restore(p: Place): void {
    this.lastD = NaN;
    this.s = p.s;
    if (p.roadVersion !== ROAD_VERSION) {
      const half = roadHalfAt(p.s) - 0.7;
      this.putOnRoad(p.s, Math.max(-half, Math.min(half, p.lane)));
    } else {
      this.fx = p.x;
      this.fz = p.z;
      this.yaw = p.yaw;
      this.lane = p.lane;
    }
    this.land.road.ensure(p.s + 2000);
    // the world stays closed as far as it had been (never ahead of where the car is)
    this.progress = new Progress(this.land.road, Math.max(p.s, Math.min(p.reached ?? p.s, p.s + KEEP_BEHIND)));
    this.world.progress = this.progress;
    Object.assign(this.motion, { vy: 0, r: 0, delta: 0 });
  }

  /** Carries the trip on from an earlier visit. */
  set trip(m: number) {
    this.distance = m;
  }

  /** Saved map tiles to use instead of building them. */
  primeTiles(tiles: Map<string, import("./world").TileData>): void {
    this.world.prime(tiles);
  }

  /** Tiles built since last asked, to keep for next time. */
  takeFreshTiles() {
    return this.world.takeFresh();
  }

  /** Puts the car on the road at arc length s, `lane` metres right of the centre, facing along it. */
  private putOnRoad(s: number, lane: number) {
    const p = this.land.road.at(s, this.pt);
    const [rx, rz] = rightOf(p.heading);
    this.s = s;
    this.lane = lane;
    this.fx = p.x + rx * lane;
    this.fz = p.z + rz * lane;
    this.yaw = p.heading;
    this.camYaw = p.heading;
    Object.assign(this.motion, { vy: 0, r: 0, delta: 0 });
    this.footing = null;
  }

  /** Back to the nearest bit of road, in the right-hand lane, pointing the way the road goes. */
  resetToRoad(): void {
    this.lastD = NaN;
    const f = this.probe.at(this.fx, this.fz);
    // (never into the closed part of the road behind)
    this.putOnRoad(Math.max(this.progress.boundary + 60, Number.isFinite(f.s) ? f.s : this.s), LANE_OFFSET);
    this.cine = null;
    this.place(0);
    this.placeCamera(0, this.camMode, 0, true);
  }

  setCar(cfg: VehicleConfig): void {
    this.carRoot.clear();
    this.car.dispose();
    this.car = buildCar(cfg);
    this.chassis = chassisOf(cfg, this.car.length);
    this.formula = cfg.ui.silhouette === "formula";
    this.mountCar();
  }

  /** Swaps in another model of the same car (an authored .glb once it has loaded). */
  setCarModel(next: CarModel): void {
    this.car.root.removeFromParent();
    this.car.dispose();
    this.car = next;
    this.mountCar();
  }

  private mountCar() {
    const inner = this.car.root;
    inner.position.x = -this.car.length / 2; // the car's middle sits on the road point
    this.carRoot.add(inner);
    this.carRoot.updateWorldMatrix(true, true);
    const inverse = this.carRoot.matrixWorld.clone().invert();
    const bounds = new THREE.Box3();
    const part = new THREE.Box3();
    const matrix = new THREE.Matrix4();
    inner.traverse((node) => {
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
    this.reflections.attach(inner);
    this.flames?.dispose();
    this.flames = new ExhaustFlames(this.car.exhausts);
    this.car.body.add(this.flames.group);
    const lamps = this.car.headlights;
    this.beamOrigin = lamps.length
      ? lamps.reduce((sum, lamp) => sum.add(lamp), new THREE.Vector3()).divideScalar(lamps.length)
      : null;
  }

  /** Fire from the exhaust: a backfire's bang, an overrun pop, a hard upshift's crack. */
  burst(kind: "bang" | "pop" | "crack"): void {
    this.flames.burst(kind);
  }

  resize(w: number, h: number, dpr: number): void {
    this.size = { w, h };
    this.dpr = dpr;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.applySize();
  }

  private applySize() {
    const pr = Math.min(2, this.dpr * this.quality);
    this.renderer.setPixelRatio(pr);
    this.renderer.setSize(this.size.w, this.size.h, false);
    this.composer.setPixelRatio(pr);
    this.composer.setSize(this.size.w, this.size.h);
    this.bloom.resolution.set(this.size.w * pr * 0.4, this.size.h * pr * 0.4);
  }

  /** The graphics settings: resolution, how far out the world is built, shadows, glow, clouds, field of view. */
  setGraphics(g: Graphics): void {
    // a chosen percentage is drawn as chosen; only Auto trades sharpness for frame rate
    this.resolution.configure(g.scale === "auto" ? 1 : g.scale, g.scale === "auto" && g.adaptiveResolution);
    if (this.quality !== this.resolution.scale) {
      this.quality = this.resolution.scale;
      this.applySize();
    }
    this.world.setRange(g.range);
    this.atmo.setQuality(g.shadows, g.clouds);
    this.bloomAllowed = g.bloom;
    this.fovBase = g.fov;
    this.shakeAllowed = g.shake ?? true;
    this.blurAllowed = (g.motionBlur ?? false) && this.shakeAllowed;
    const samples = this.blurAllowed ? Math.min(4, this.renderer.capabilities.maxSamples) : 0;
    setSceneSamples(this.composer, samples);
    // the light is worked out again next frame (shadows and glow go with it)
    this.lastHour = NaN;
  }

  /** Uses the actual drawn-frame interval, before the simulation clamps a long step. */
  pace(frameMs: number, targetMs: number): void {
    this.environmentFrameAt = performance.now();
    this.environmentFrameBudget = frameMs <= targetMs * 1.1 ? targetMs : 0;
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

  /** Total distance driven, m. */
  get trip(): number {
    return this.distance;
  }

  /** Off across country, well clear of the road. */
  private get offRoad(): boolean {
    const f = this.footing;
    return !f || !Number.isFinite(f.d) || Math.abs(f.d) > roadHalfAt(this.s) + 8;
  }

  /**
   * The autopilot takes the wheel (on) or hands it back. Taking it, it carries on in the lane the
   * car is in; if the car is out in the fields it's put back on the road first.
   */
  syncAutoSteer(setting: boolean, running: boolean): void {
    const changed = setting !== this.autopilotSetting;
    const ignitionChanged = running !== this.autopilotRunning;
    this.autopilotSetting = setting;
    this.autopilotRunning = running;
    if (changed || (setting && ignitionChanged)) this.setAutoSteer(setting && running);
  }

  setAutoSteer(on: boolean): void {
    if (on === this.autoSteer) return;
    this.autoSteer = on;
    if (on) {
      const f = this.probe.at(this.fx, this.fz);
      if (!Number.isFinite(f.d) || Math.abs(f.d) > roadHalfAt(this.s) + 8) this.resetToRoad();
      else this.lane = Math.max(-roadHalfAt(this.s) + 1, Math.min(roadHalfAt(this.s) - 1, f.d));
    }
  }

  /** The slope along the car (rise per metre), for gravity in the simulation. */
  get lateralAccel(): number {
    return this.prevV * this.motion.r;
  }

  get grade(): number {
    return this.airborne ? 0 : Math.tan(this.tiltP);
  }

  get rumbleSurface(): boolean {
    return (!!this.footing && !this.footing.road) || Math.abs(this.heave.velocity) > 0.65 || this.roadFeedback.rumble > 0.1 || this.roadFeedback.joint > 0;
  }

  private readonly acousticSample: AcousticSample = { overhead: Infinity, wall: Infinity, passing: Infinity };

  get soundPlace(): AcousticSample {
    this.world.sampleAcoustics(this.fx, this.carY + 0.8, this.fz, this.acousticSample);
    return this.acousticSample;
  }

  /** Underfoot in free roam: what slows the car (grass, dirt, water) and whether it's run into deep water. */
  get surface(): { offRoad: boolean; depth: number; blocked: boolean; slide: number } {
    const f = this.footing;
    return { offRoad: !!f && !f.road, depth: f ? f.depth : 0, blocked: this.blocked, slide: this.slide };
  }

  get journeyOnRoad(): boolean { return !!this.footing?.road && !this.blocked && !this.airborne; }
  get journeySmooth(): boolean { return this.journeyOnRoad && this.slide < 0.2; }

  /** The road ahead, for a driver (or the autopilot) choosing a speed: tightest bend within `ahead` m. */
  bendAhead(ahead: number): { curvature: number; at: number }[] {
    const out = this.aheadBends;
    const count = this.offRoad ? 0 : Math.ceil(ahead / 2) + 1;
    for (let i = 0; i < count; i++) {
      const at = Math.min(ahead, i * 2);
      const k = this.land.road.curvatureAt(this.s + at);
      const curvature = Math.abs(k / Math.max(0.5, 1 - k * this.lane));
      if (i < out.length) { out[i].curvature = curvature; out[i].at = at; }
      else out.push({ curvature, at });
    }
    out.length = count;
    return out;
  }

  get paused(): boolean {
    return this.pauseActive;
  }

  setPaused(paused: boolean, reducedMotion = false): void {
    this.pauseMotion = !reducedMotion;
    if (paused === this.pauseActive) return;
    this.pauseActive = paused;
    if (paused) {
      this.previewHour = false;
      this.pauseCamera = { position: this.camera.position.clone(), quaternion: this.camera.quaternion.clone(), up: this.camera.up.clone(), fov: this.camera.fov };
      this.pauseAngle = this.yaw + 2.3;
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
    const n = this.atmo.shadowInputs(v);
    const cam = this.camera.position;
    const car = this.carRoot;
    v[n] = cam.x; v[n + 1] = cam.y; v[n + 2] = cam.z;
    v[n + 3] = car.position.x; v[n + 4] = car.position.y; v[n + 5] = car.position.z;
    v[n + 6] = car.quaternion.x; v[n + 7] = car.quaternion.y; v[n + 8] = car.quaternion.z; v[n + 9] = car.quaternion.w;
    v[n + 10] = car.children[0]?.id ?? 0;
    v[n + 11] = this.world.shadowEpoch;
    v[n + 12] = this.time;
    return this.shadowDirty.changed(v);
  }

  private framePaused(dt: number, drive: Drive, look: Look): void {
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
    this.updateLights(drive);
    this.updateRain(this.weather.snow || this.weather.rain, Math.abs(drive.speedKmh) / 3.6, this.yaw);
    const worldAt = this.timings.start();
    this.world.update(this.camera.position.x, this.camera.position.z, this.s);
    this.timings.end("world", worldAt);
    this.atmo.follow(this.camera.position, car, this.time);
    if (this.shadowStale()) this.renderer.shadowMap.needsUpdate = true;
    this.speedBlur.uniforms.amount.value = 0;
    this.bloom.enabled = this.bloomOn;
    if (this.bloomOn) {
      pinSceneTarget(this.composer);
      this.composer.render(0);
    }
    else this.renderer.render(this.scene, this.camera);
    this.environmentFrameCost = performance.now() - this.environmentFrameAt;
  }

  frame(dt: number, drive: Drive, look: Look): void {
    if (this.pauseActive) {
      this.framePaused(dt, drive, look);
      return;
    }
    dt = this.simulationDelta(dt);
    this.time += dt;
    this.lookTime += dt;
    const signedV = drive.speedKmh / 3.6;
    const v = Math.abs(signedV);
    this.distance += Math.abs(v) * dt;
    this.spin = drive.wheelspin;
    this.applyLook(look, false);
    this.prewarmEnvironment(look, dt);
    this.snowCover = this.season === "winter" ? freshSnow(this.snowCover, this.weather.snow ?? 0, dt) : 0;
    this.world.setSnow(this.snowCover);
    this.drive(drive, signedV, dt);
    const accel = dt > 0 ? (v - this.prevV) / dt : 0;
    this.accelSm = damp(this.accelSm, accel, 3, dt);
    this.prevV = v;
    // the body on its springs: squats under power, dives on the brakes
    // (about a degree and a half nose-down under hard braking: a real car's dive)
    const pitchTarget = THREE.MathUtils.clamp(accel * (drive.reverse ? -0.0028 : 0.0028) + (drive.shiftImpulse ?? 0) * 0.012, -0.026, 0.018);
    this.pitchVel += ((pitchTarget - this.pitch) * 140 - this.pitchVel * 14) * dt;
    this.pitch += this.pitchVel * dt;

    this.place(dt, drive);
    this.updateRoadFeedback(dt, drive.speedKmh);
    const heading = this.yaw;
    const worldAt = this.timings.start();
    this.world.update(this.camera.position.x, this.camera.position.z, this.s);
    this.timings.end("world", worldAt);
    this.updateLights(drive);
    this.updateNightAtmosphere(dt);
    this.placeCamera(dt, look.camera, v, false);
    this.world.cameraFade.target.value.copy(this.carRoot.position);
    this.world.cameraFade.target.value.y += 0.8;
    if (this.shakeAllowed) this.camera.rotateX((drive.shiftImpulse ?? 0) * 0.004);
    this.updateRain(this.weather.snow || this.weather.rain, v, heading);
    this.world.animate(this.time, look.weather === "changing" ? this.weather.cloud * 0.3 + this.weather.rain * 0.7 : look.weather === "rain" ? 1 : look.weather === "fog" ? 0.25 : 0);
    this.kickUp(dt, v);
    this.flames.update(dt, this.time, Math.abs(v));
    this.layRubber(v, drive);
    this.followProgress(dt, v, (drive.reverse ? -1 : 1) * (signedV < 0 ? -1 : 1));
    this.puffs.update(dt, 0.3 + 0.7 * (1 - this.atmo.light.night), this.size.h * this.renderer.getPixelRatio(), this.camera.fov);
    this.atmo.follow(this.camera.position, this.carRoot.position, this.time);
    this.shadowDirty.reset();
    this.renderer.shadowMap.needsUpdate = true;
    this.speedBlur.uniforms.amount.value = speedBlurAmount(drive.speedKmh, this.blurAllowed && (look.camera === "chase" || look.camera === "far" || look.camera === "hood"));
    this.bloom.enabled = this.bloomOn;
    const renderAt = this.timings.start();
    if (this.gpuTimer) { this.renderer.info.reset(); this.gpuTimer.begin(); }
    if (this.bloomOn || this.speedBlur.uniforms.amount.value > 0) {
      pinSceneTarget(this.composer);
      this.composer.render(dt);
    }
    else this.renderer.render(this.scene, this.camera);
    this.gpuTimer?.end();
    this.programWatch?.poll(this.renderer.info.programs, ++this.watchFrame);
    this.timings.end("render", renderAt);
    this.environmentFrameCost = performance.now() - this.environmentFrameAt;
  }

  private updateRoadFeedback(dt: number, speedKmh: number): void {
    const feelPoint = this.land.road.at(this.s, this.pt);
    this.roadFeedback.step(this.s, bridgeAt(feelPoint, this.feelHills, this.feelSupport), feelPoint.halfWidth ?? roadHalfAt(this.s), feelPoint.curvature, this.footing?.d ?? this.lane, this.car.width, speedKmh, !!this.footing?.road && !this.airborne, dt);
    this.carRoot.position.y += this.roadFeedback.bump + this.roadFeedback.rumble * 0.002 * Math.sin(this.s * Math.PI * 2 / 0.8);
  }

  /** What's under the tyres, and its grip for an ordinary road tyre. */
  private ground(): { name: string; mu: number; loose: boolean } {
    const f = this.footing;
    if (!f) return { name: "Tarmac", mu: 1, loose: false };
    if (f.depth > 0.05) return { name: "Water", mu: 0.35, loose: true };
    if (this.season === "winter") return { name: f.road ? "Packed snow / ice" : "Loose snow", mu: winterGrip(this.chassis.offRoad, f.road, this.fx, this.fz) * snowfallGrip(this.snowCover ?? 0), loose: !f.road };
    if (f.road) return this.atmo.light.wet > 0.05 ? { name: "Wet tarmac", mu: 1, loose: false } : { name: "Tarmac", mu: 1, loose: false };
    // grass grips better than loose dry dirt and sand
    return f.dry > 0.6 ? { name: "Dirt", mu: 0.55, loose: true } : { name: "Grass", mu: 0.64 - 0.1 * f.dry, loose: true };
  }

  /** Grip under this car's tyres: the surface's, times what its tyres make of it. */
  private grip(): number {
    if (this.airborne) return 0.02; // nothing to grip in the air: the wheels spin free
    const g = this.ground();
    const standing = this.footing?.road ? roadPuddle(this.weather.wet, this.fx, this.fz) : this.footing?.depth ?? 0;
    return surfaceGrip(this.chassis, g.mu, g.loose) * wetGrip(this.weather.wet, g.loose, standing) * bumpContact(this.heave.velocity, this.prevV);
  }

  /**
   * The most force the driven wheels can put down before they spin, N: grip times the weight on
   * them. Weight moves onto the rear under power and up a hill (good for a rear-drive car); an
   * all-wheel-drive car has all four. Downforce adds to it at speed.
   */
  get traction(): number {
    // (cornering lifts the inside wheel: an open diff loses drive to it)
    return tractionLimit(this.chassis, this.grip(), this.accelSm, Math.tan(this.tiltP), this.prevV, this.prevV * this.motion.r);
  }

  /** The most braking force the tyres can take here before the wheels lock, N. */
  get brakeGrip(): number {
    return brakeLimit(this.chassis, this.grip(), this.prevV);
  }

  /** The force the tyres are taking out of the car's speed through bends and slides, N. */
  get scrub(): number {
    const f = this.footing;
    return (this.motion.scrub ?? 0) + (f && !f.road ? looseResistance(this.chassis, f.dry, this.prevV) : 0);
  }

  /** Stability control is braking a wheel to keep the car in line. */
  get escActive(): boolean {
    return Boolean(this.motion.esc);
  }

  /** The car's own driver aids (ABS, traction and stability control). */
  get carAids(): Aids {
    return this.chassis.aids;
  }

  /** The surface under the car and how its grip compares with a road car's on dry tarmac. */
  get gripInfo(): { name: string; factor: number } {
    return { name: this.ground().name, factor: this.grip() };
  }

  /**
   * Moves the car: the tyre model turns steering into yaw and sideways slip, and the car goes
   * the way it's actually travelling. On autopilot it steers itself along its lane.
   */
  private drive(drive: Drive, v: number, dt: number) {
    const direction = drive.reverse ? -1 : 1;
    const travelDirection = direction * (v < 0 ? -1 : 1);
    const assisted = this.autoSteer && !drive.reverse;
    const steer = assisted ? this.laneAssist(drive.steer, v, dt) : drive.steer;
    this.slide = stepHandling(this.motion, this.chassis, { vx: Math.abs(v), steer, accel: this.accelSm, mu: this.grip(), aids: this.aids ?? undefined, locked: drive.locked, wheelspin: drive.wheelspin, assisted, bank: this.tiltR * travelDirection, loose: this.ground().loose }, dt);
    this.yaw += this.motion.r * travelDirection * dt;
    // off a rail, the nose eases round to run along it rather than snapping
    if (this.glance) {
      this.yaw += wrapAngle(this.glance.yaw - this.yaw) * (1 - Math.exp(-9 * dt));
      this.glance.t -= dt;
      if (this.glance.t <= 0) this.glance = null;
    }
    const c = Math.cos(this.yaw);
    const sn = Math.sin(this.yaw);
    const vy = this.motion.vy * (v < 0 ? -1 : 1);
    let nx = this.fx + (c * v * direction - sn * vy * direction) * dt;
    let nz = this.fz + (sn * v * direction + c * vy * direction) * dt;
    // the guardrails: run into one and it stops you there
    const kept = this.railCheck(nx, nz, c * v * direction - sn * vy * direction, sn * v * direction + c * vy * direction, Math.abs(v));
    if (kept) [nx, nz] = kept;
    // the closed road behind: you're held short of it (by road still ahead, you never are)
    const p = this.progress;
    const was = p.ahead(this.fx, this.fz);
    const next = p.ahead(nx, nz);
    if (next < 25 && next < was) {
      const near = this.probe.at(nx, nz);
      if (!(Number.isFinite(near.s) && Math.abs(near.d) < 200 && near.s >= p.boundary + 25)) {
        // slowed hard and held there (no wall to hit, so no bang)
        nx = this.fx;
        nz = this.fz;
        this.motion.vy *= 0.5;
        this.impact = { share: Math.min(this.impact?.share ?? 1, 0.6), strength: 0 };
      }
    }
    // deep water stops you at the edge; shallows you can splash through
    const ahead = this.probe.at(nx + c * this.car.length * 0.5, nz + sn * this.car.length * 0.5);
    this.blocked = ahead.depth > 1.1;
    if (!this.blocked) {
      this.fx = nx;
      this.fz = nz;
    } else this.motion.vy = 0;
    // too steep across: the car slides down the hill sideways
    const over = Math.abs(this.tiltR) - 0.5;
    if (over > 0 && !this.chassis.bike && !kept) {
      const down = -Math.sign(this.tiltR);
      this.fx += -sn * down * over * 9 * dt;
      this.fz += c * down * over * 9 * dt;
    }
  }

  /**
   * The guardrails, solid. If this step would carry the car through one (from the road, or
   * from the fields behind it) it stops at the rail: the speed along the rail is kept (less
   * the scrape), the speed into it is lost bar a small bounce, and the car is turned to glance
   * off along it. Sparks fly, the picture jolts, and the knock is handed to the engine.
   * Returns where the car ends up, or null if it hit nothing.
   */
  private railCheck(nx: number, nz: number, wx: number, wz: number, v: number): [number, number] | null {
    const start = this.probe.at(this.fx, this.fz, this.railFooting);
    this.lastD = start.d;
    const steps = Math.max(1, Math.ceil(Math.hypot(nx - this.fx, nz - this.fz)));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const hit = this.railContact(this.fx + (nx - this.fx) * t, this.fz + (nz - this.fz) * t, wx, wz, v);
      if (hit) return hit;
    }
    return null;
  }

  private railContact(nx: number, nz: number, wx: number, wz: number, v: number): [number, number] | null {
    const f = this.probe.at(nx, nz, this.railFooting);
    const was = this.lastD;
    this.lastD = f.d;
    if (!Number.isFinite(f.d) || !Number.isFinite(was)) return null;
    const side = (Math.abs(was) > 0.01 ? Math.sign(was) : Math.sign(f.d)) as 1 | -1;
    if (!this.world.barriers.has(f.s, side)) return null;
    const p = this.land.road.at(f.s, this.pt);
    const angle = this.yaw - p.heading;
    const half = this.chassis.bike ? 0.4 : Math.abs(Math.cos(angle)) * this.car.width / 2 + Math.abs(Math.sin(angle)) * this.car.length / 2 + 0.08;
    const inner = barrierAt(f.s) - half;
    const outer = barrierAt(f.s) + half;
    const a0 = Math.abs(was);
    const a1 = side * f.d; // how far out on that side it would be
    let target: number;
    if (a0 < outer && a1 > inner) target = inner;
    else if (a0 >= outer && a1 < outer) target = outer;
    else return null;
    const rx = -Math.sin(p.heading), rz = Math.cos(p.heading);
    // the road's outward direction on that side, and along it
    const ox = rx * side;
    const oz = rz * side;
    const tx = Math.cos(p.heading);
    const tz = Math.sin(p.heading);
    const into = (wx * ox + wz * oz) * (target === inner ? 1 : -1); // speed towards the rail
    const along = wx * tx + wz * tz;
    const speed = Math.max(0.1, Math.hypot(wx, wz));
    // stay on the right side of it
    const push = (target - a1) * side;
    const cx = nx + rx * push;
    const cz = nz + rz * push;
    this.lastD = Number.isFinite(f.d) ? f.d + push : f.d;
    if (into > 0) {
      // the speed into the rail is gone (a little bounces back); a glancing scrape costs hardly
      // anything along it, a hard hit more
      const keep = Math.abs(along) * (0.97 - Math.min(0.3, into * 0.015));
      const back = -into * 0.08 * (target === inner ? 1 : -1);
      const vx2 = tx * along * (keep / Math.max(0.1, Math.abs(along))) + ox * back;
      const vz2 = tz * along * (keep / Math.max(0.1, Math.abs(along))) + oz * back;
      // glance off: the nose eases round towards where it's now going (see drive), a little
      // way back from the rail so it doesn't grind along it
      const off = target === inner ? -1 : 1;
      if (Math.hypot(vx2, vz2) > 1) this.glance = { yaw: Math.atan2(vz2 + oz * off * 0.6, vx2 + ox * off * 0.6), t: 0.35 };
      this.motion.vy *= 0.4;
      this.motion.r *= 0.4;
      const share = Math.min(1, Math.hypot(vx2, vz2) / speed);
      // a scrape at a shallow angle is just that: no knock through the car
      const knock = into < 1.5 ? 0 : into;
      this.impact = { share: Math.min(this.impact?.share ?? 1, share), strength: Math.max(this.impact?.strength ?? 0, knock) };
      this.jolt = Math.max(this.jolt, Math.min(1, knock * knock / 400));
      // sparks off the steel where it touched
      const sparks = Math.min(40, 2 + into * 3 + v * 0.1);
      const at = new THREE.Vector3(cx + ox * half * (target === inner ? 1 : -1), 0, cz + oz * half * (target === inner ? 1 : -1));
      at.y = this.probe.at(at.x, at.z).y + 0.5;
      for (let i = 0; i < sparks; i++) {
        const r = () => (this.rand() - 0.5) * 2;
        this.puffs.emit(at.x, at.y, at.z, tx * along * 0.4 + r() * 2.5, 1.5 + this.rand() * 3, tz * along * 0.4 + r() * 2.5, 0.25 + this.rand() * 0.3, 0.06, SPARK, 1);
      }
    }
    this.railPosition[0] = cx;
    this.railPosition[1] = cz;
    return this.railPosition;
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
    const from = Math.max(0, this.s - behind, this.progress.boundary);
    const n = Math.floor((ahead + (this.s - from)) / 10) + 1;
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
    out.x = this.fx;
    out.z = this.fz;
    out.yaw = this.yaw;
    out.count = n;
    out.from = from;
    out.s = this.s;
    return out;
  }

  /** The last knock against a rail since asked: the share of speed left, and how hard it was (m/s). */
  takeImpact(): { share: number; strength: number } | null {
    const hit = this.impact;
    this.impact = null;
    return hit;
  }

  /**
   * Lane assist: steers for a point on the lane a little way ahead (further at speed), the way
   * a driver looks up the road. A and D move that point across the road; let go and it drifts
   * back to the middle of the lane you're in. It always heads on along the road, never back.
   */
  private laneAssist(input: number, v: number, dt: number): number {
    const limit = roadHalfAt(this.s) - Math.min(1.05, this.car.width / 2 + 0.15);
    if (Math.abs(input) > 0.05) {
      this.lastSteerAt = this.time;
      this.lane += input * THREE.MathUtils.clamp(v * 0.12, 1.2, 3.5) * dt;
    } else if (this.time - this.lastSteerAt > 1.2) {
      this.lane = damp(this.lane, this.lane >= 0 ? LANE_OFFSET : -LANE_OFFSET, 1.4, dt);
    }
    this.lane = THREE.MathUtils.clamp(this.lane, -limit, limit);
    const look = 7 + v * 0.5;
    const p = this.land.road.at(this.s + look, this.pt);
    const [rx, rz] = rightOf(p.heading);
    const dx = p.x + rx * this.lane - this.fx;
    const dz = p.z + rz * this.lane - this.fz;
    const c = Math.cos(this.yaw);
    const sn = Math.sin(this.yaw);
    const ahead = dx * c + dz * sn;
    const side = -dx * sn + dz * c;
    const alpha = Math.atan2(side, ahead);
    // pure pursuit, less the yaw we already have (damps any sway)
    // the arc to that point, plus the extra lock the car's understeer needs to hold it
    const curv = (2 * Math.sin(alpha)) / Math.max(4, Math.hypot(dx, dz));
    const delta = Math.atan(this.chassis.wheelbase * curv) + (UNDERSTEER + this.chassis.compliance) * v * v * curv - this.motion.r * 0.04;
    return THREE.MathUtils.clamp(delta / steerLock(v), -1, 1);
  }

  /** Stands the car on whatever is under its four corners, tilting with the slope, and rolls the body. */
  private place(dt: number, drive?: Drive) {
    const bike = this.chassis.bike;
    const c = Math.cos(this.yaw);
    const sn = Math.sin(this.yaw);
    const f = this.probe.at(this.fx, this.fz);
    this.footing = f;
    if (Number.isFinite(f.s)) this.s = f.s;
    // the ground under each tyre, where the tyres actually are
    const spots = this.car.wheels.map((w) => {
      const x = w.node.position.x - this.car.length / 2;
      const z = w.node.position.z;
      const wx = this.fx + c * x - sn * z;
      const wz = this.fz + sn * x + c * z;
      const ground = this.probe.at(wx, wz);
      return { x, z, front: w.front, h: ground.y, rough: ground.road ? 0 : roughHeight(wx, wz, ground.dry) };
    });
    const avg = (pick: (p: (typeof spots)[number]) => boolean) => {
      const ps = spots.filter(pick);
      if (!ps.length) return null;
      const mean = (get: (p: (typeof spots)[number]) => number) => ps.reduce((a, p) => a + get(p), 0) / ps.length;
      return { h: mean((p) => p.h), rough: mean((p) => p.rough), at: mean((p) => p.x), z: mean((p) => p.z) };
    };
    const front = avg((p) => p.front);
    const rear = avg((p) => !p.front);
    const left = avg((p) => p.z < -0.01);
    const right = avg((p) => p.z > 0.01);
    const pitch = front && rear ? Math.atan2(front.h - rear.h, front.at - rear.at) : 0;
    const roll = !bike && left && right ? Math.atan2(left.h - right.h, right.z - left.z) : 0;
    if (!dt) {
      this.tiltP = pitch;
      this.tiltR = roll;
    } else if (this.airborne) {
      // in the air the car keeps its attitude, the nose dropping slowly as it falls
      this.tiltP = damp(this.tiltP, Math.atan2(this.carVy, Math.max(5, this.prevV)) * 0.7, 1.6, dt);
      this.tiltR = damp(this.tiltR, 0, 1, dt);
    } else {
      this.tiltP = damp(this.tiltP, pitch, 18, dt);
      this.tiltR = damp(this.tiltR, roll, 18, dt);
    }
    // stood so no tyre is below the ground at the tilt it has now (a contact point at (x, z) on
    // the car sits x·sin(pitch) - z·sin(roll)·cos(pitch) above the car's origin)
    const sP = Math.sin(this.tiltP);
    const sR = Math.sin(this.tiltR) * Math.cos(this.tiltP);
    let y = spots.length ? Math.max(...spots.map((p) => p.h - (p.x * sP - p.z * sR))) : f.y;
    // in the shallows the wheels stay on the bed
    if (f.depth > 0) y = Math.max(y, WATER_Y - 0.5);
    if (!dt) {
      this.carY = y;
      this.carVy = 0;
      this.airborne = false;
    } else {
      // where the car would be on its own momentum: if the ground falls away faster than that
      // (over a crest at speed, off a ledge), the wheels leave it and the car flies
      const free = this.carY + this.carVy * dt - 0.5 * G * dt * dt;
      if (y < free - (this.airborne ? 0 : 0.06)) {
        this.airborne = true;
        this.carY = free;
        this.carVy -= G * dt;
      } else {
        if (this.airborne) {
          // touchdown: the springs take it, the picture thumps with how hard it came down
          const hit = -this.carVy;
          this.jolt = Math.max(this.jolt, Math.min(1, hit / 9));
          this.pitchVel -= Math.min(0.6, hit * 0.04);
          if (hit > 6) this.impact = { share: Math.min(this.impact?.share ?? 1, Math.max(0.75, 1 - (hit - 6) * 0.03)), strength: Math.max(this.impact?.strength ?? 0, hit - 4) };
          this.airborne = false;
        }
        // on the ground it rides the ground, and carries the ground's rise as its vertical speed
        // (rising never lags: that's what put cars into hillsides)
        const vy = (y - this.carY) / dt;
        this.carVy = THREE.MathUtils.clamp(damp(this.carVy, vy, 25, dt), -40, 40);
        this.carY = y;
      }
    }
    const v = this.prevV;
    const latAccel = v * this.motion.r;
    // cars roll out of a bend on their springs; bikes lean into it
    // (a real car rolls 2-3 degrees at 1 g)
    const rollTarget = bike ? Math.atan(latAccel / G) : THREE.MathUtils.clamp(-latAccel * 0.0045, -0.04, 0.04);
    this.roll = dt ? damp(this.roll, rollTarget, 6, dt) : rollTarget;
    const moving = Math.min(1, v / 4);
    const rough = spots.reduce((sum, p) => sum + p.rough, 0) / Math.max(1, spots.length);
    const pitchBump = front && rear ? (front.rough - rear.rough) / this.chassis.wheelbase : 0;
    const rollBump = !bike && left && right ? (left.rough - right.rough) / Math.max(1, this.chassis.track) : 0;
    stepSpring(this.heave, rough * moving, dt, 0.075);
    stepSpring(this.bumpPitch, (pitchBump + (f.road ? 0 : (pitch - this.tiltP) * 0.4)) * moving, dt, 0.055);
    stepSpring(this.bumpRoll, rollBump * moving, dt, 0.045);
    this.car.body.position.y = this.heave.value;
    this.carRoot.position.set(this.fx, this.carY, this.fz);
    this.carRoot.rotation.set(this.tiltR + (bike ? this.roll : 0), -this.yaw, this.tiltP, "YZX");
    // the body pitches and rolls about its middle, at about hub height, not about the road
    const bodyRoll = bike ? 0 : this.roll;
    this.car.body.rotation.set(bodyRoll + this.bumpRoll.value, 0, this.pitch + this.bumpPitch.value);
    const pivot = this.pivot.set(this.car.length / 2, this.car.wheelbaseMid + 0.12, 0);
    const turned = this.turned.copy(pivot).applyEuler(this.car.body.rotation);
    this.car.body.position.x = pivot.x - turned.x;
    this.car.body.position.y += pivot.y - turned.y;
    this.car.body.position.z = pivot.z - turned.z;
    const steering = Math.tan(this.motion.delta);
    const wheelbase = front && rear ? front.at - rear.at : this.chassis.wheelbase;
    const travel = bike || this.formula ? 0.05 : 0.095;
    for (let i = 0; i < this.car.wheels.length; i++) {
      const { node, rotor, r, restY, front: steers } = this.car.wheels[i];
      const spot = spots[i];
      const groundGap = this.carY + spot.x * sP - spot.z * sR - spot.h;
      const drop = this.airborne ? -travel * 0.65 : THREE.MathUtils.clamp(-groundGap, -travel, 0);
      const targetY = restY + drop;
      node.position.y = dt ? Math.max(targetY, damp(node.position.y, targetY, 24, dt)) : targetY;
      // The inside front tyre follows the tighter arc. Bikes use one steered front wheel.
      const turn = steers ? Math.atan2(steering, 1 - spot.z * steering / wheelbase) : 0;
      const driven = steers ? this.chassis.rearDrive < 1 : this.chassis.rearDrive > 0;
      const slip = driven ? (drive?.wheelspin ?? 0) * 12 : 0;
      const locked = drive?.locked && (!drive.handbrake || !steers || drive.brake > 0);
      const travelM = locked ? 0 : (Math.abs(v) + slip) * dt * (drive?.reverse ? -1 : 1) * (drive && drive.speedKmh < 0 ? -1 : 1);
      node.rotation.y = -turn;
      rotor.rotation.z = (rotor.rotation.z - travelM / r) % (Math.PI * 2);
    }
  }

  /**
   * Carries the closed line forward as the car gets further than ever along the road, works out
   * whether to warn the driver (heading back down the road, or nearing the closed road).
   */
  private followProgress(dt: number, v: number, direction: number) {
    const f = this.footing;
    const p = this.progress;
    if (f && Number.isFinite(f.s) && Math.abs(f.d) < 60) p.advance(f.s);
    // which way the car is actually travelling, against the road's own direction here
    const c = Math.cos(this.yaw);
    const sn = Math.sin(this.yaw);
    const tx = (c * v - sn * this.motion.vy) * direction;
    const tz = (sn * v + c * this.motion.vy) * direction;
    const speed = Math.hypot(tx, tz);
    let wrong = false;
    let closing: boolean;
    if (f && Number.isFinite(f.s) && Math.abs(f.d) < 40) {
      const [rx, rz] = p.directionAt(f.s);
      wrong = this.wrongWay.update(dt, tx, tz, speed, rx, rz);
      // nearing the closed road, heading back along it (measured along the road: a
      // winding road can bring the straight closed line close beside you going forward)
      closing = f.s - p.boundary < 160 && tx * rx + tz * rz < -1;
    } else {
      this.wrongWay.update(dt, 0, 0, 0, 1, 0);
      // off across country: by the line itself
      closing = p.ahead(this.fx, this.fz) < 160 && tx * p.line.ax + tz * p.line.az < -1;
    }
    this.warning = closing ? "closed" : wrong ? "wrong-way" : null;
  }

  /**
   * Skid marks under any tyre that's sliding: the driven ones when they spin, the rears in a
   * drift, all four when the brakes lock. Black rubber on the road, dark ruts off it.
   */
  private layRubber(v: number, drive: Drive) {
    if (this.airborne) return;
    const f = this.footing;
    const onRoad = !f || f.road;
    const ground = onRoad ? RUBBER : RUT;
    const rearSlide = Math.max(0, this.slide - 0.25) / 0.75;
    const at = this.rubberAt;
    const fwd = this.rubberFwd.set(Math.cos(this.yaw), 0, Math.sin(this.yaw));
    this.car.wheels.forEach((w, i) => {
      const driven = w.front ? this.chassis.rearDrive < 1 : true;
      const locked = drive.locked && (!drive.handbrake || !w.front || drive.brake > 0);
      let amount = Math.max(locked ? 0.9 : 0, w.front ? rearSlide * 0.35 : rearSlide, driven ? Math.max(0, this.spin - 0.15) * 1.4 : 0);
      if (v < 0.5 && this.spin < 0.2) amount = 0;
      if (f && f.depth > 0.05) amount = 0; // nothing to mark under water
      w.node.getWorldPosition(at);
      at.y = this.probe.at(at.x, at.z).y;
      this.skids.lay(i, at, fwd, this.chassis.bike ? 0.12 : 0.22, Math.min(1, amount), ground);
    });
  }

  /** What the rear wheels throw up: dust off the road, spray in water, a mist on wet tarmac. */
  private kickUp(dt: number, v: number) {
    if (this.airborne) return;
    const f = this.footing;
    let kind: "dust" | "spray" | "mist" | "smoke" | null = null;
    const spin = this.spin;
    if (f && f.depth > 0.05 && (v > 1 || spin > 0.2)) kind = "spray";
    else if (f && !f.road && (v > 2 || spin > 0.2)) kind = "dust";
    else if (spin > 0.25 || this.slide > 0.45) kind = "smoke";
    else if (this.atmo.light.wet > 0 && v > 12) kind = "mist";
    if (!kind) {
      this.puffDue = 0;
      return;
    }
    // spinning wheels throw it up even standing still
    // a drift or a burnout pours out smoke, more the harder and faster the tyres are sliding
    const rate = kind === "smoke" ? (30 + v * 1.2) * Math.max(spin, this.slide) : (kind === "spray" ? 1.5 : kind === "dust" ? 0.9 : 0.35) * Math.max(v, spin * 20);
    this.puffDue += rate * dt * (kind === "mist" ? this.weather.wet : kind === "dust" ? 1 - this.weather.wet * 0.8 : 1);
    if (this.puffDue < 1) return;
    const color =
      kind === "dust"
        ? srgbColor(0.3, 0.24, 0.16).lerp(srgbColor(0.74, 0.64, 0.46), f?.dry ?? 0.5)
        : kind === "spray"
          ? srgbColor(0.86, 0.9, 0.95)
          : kind === "smoke"
            ? srgbColor(0.88, 0.88, 0.9)
            : srgbColor(0.72, 0.74, 0.78);
    const [life, size, opacity, lift] =
      kind === "dust" ? [1.7, 0.7, 0.35 + 0.3 * (f?.dry ?? 0.5), 1.4] : kind === "spray" ? [0.9, 0.5, 0.6, 3] : kind === "smoke" ? [3.2, 1.3, 0.38, 0.7] : [0.8, 0.9, 0.16, 0.6];
    this.carRoot.updateMatrixWorld(true);
    const fwd = this.puffFwd.set(1, 0, 0).transformDirection(this.carRoot.matrixWorld);
    const at = this.puffAt;
    while (this.puffDue >= 1) {
      this.puffDue -= 1;
      for (const w of this.car.wheels) {
        if (w.front) continue;
        w.node.getWorldPosition(at);
        const r = () => (this.rand() - 0.5) * 2;
        // (smoke starts above the road so its puffs don't cut flat where they meet it)
        const y0 = kind === "smoke" ? at.y + size * 0.25 : at.y - w.r * 0.6;
        this.puffs.emit(at.x + r() * 0.2, y0, at.z + r() * 0.2, -fwd.x * v * 0.12 + r(), lift * (0.6 + this.rand() * 0.6), -fwd.z * v * 0.12 + r(), life * (0.7 + this.rand() * 0.6), size, color, opacity);
      }
    }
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
    this.distantLights.update(this.s, night, this.journeyScenery.landmarks, this.size.h * this.renderer.getPixelRatio(), this.camera.fov);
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
    this.nightRoad.update(this.s, night, projects);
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
    this.world.roadReflection.updateTail(carPosition, this.yaw, this.car.length,
      enabled && !this.formula ? night : 0, this.formula ? 0 : night * drive.brake);
    this.setBeamActive(projects);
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
    const level = Math.cos(this.tiltP);
    beam.target.position.copy(beam.position).add(tmpV.set(
      Math.cos(this.yaw) * level, Math.sin(this.tiltP), Math.sin(this.yaw) * level,
    ));
    this.world.roadReflection.update(this.beamMaps[this.beam], this.beam, beam.position, beam.target.position, Math.max(0.45, dim));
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
        this.hourAt = this.hourJumpAt = now;
      } else if (now - this.hourAt >= 2) {
        this.hourFrom = look.hour;
        this.hourAt = now - 2;
      }
      this.requestedHour = look.hour;
    }
    this.shownHour = easeHour(this.hourFrom, this.requestedHour, now - this.hourAt);
    if (!force && !seasonChanged && look.weather !== "changing" && this.shownHour === this.lastHour && look.weather === this.lastWeather) return;
    this.weather = weatherAt(look.weather, this.seed, this.time, season);
    this.lastHour = this.shownHour;
    this.lastWeather = look.weather;
    this.atmo.set(this.shownHour, look.weather, this.scene, season, this.weather);
    const L = this.atmo.light;
    this.reflections.setLight(L.elevation, this.atmo.hemi.color);
    this.world.setLight(L.wet);
    const glow = THREE.MathUtils.smoothstep(L.night, 0, 0.3);
    this.bloom.strength = (0.2 + L.night * 0.22) * Math.max(glow, L.wet);
    this.bloomOn = this.bloomAllowed && this.bloom.strength > 0.02;
  }

  private prewarmEnvironment(look: Look, dt: number): void {
    const currentKey = this.atmo.environmentKey;
    if (!Number.isFinite(currentKey)) return;
    const now = this.environmentFrameAt;
    const hourCycle = Boolean(look.hourCycle) && !this.pauseActive;
    if (!Number.isNaN(this.prewarmFrom) && (this.prewarmFrom !== currentKey || !Object.is(this.prewarmHourAt, this.hourJumpAt)
      || this.prewarmSeasonAt !== this.seasonAt || this.prewarmHourCycle !== hourCycle || this.prewarmPaused !== this.pauseActive)) {
      this.atmo.cancelPrewarm();
      this.prewarmFrom = NaN;
      this.environmentSearchAt = 0;
    }

    const gpuMs = this.gpuTimer?.latest;
    const budget = this.environmentFrameBudget;
    if (this.environmentFrameCost + 4 > budget || (gpuMs !== undefined && gpuMs > budget * 0.65)
      || performance.now() - now > budget * 0.25) return;
    if (this.prewarmFrom === currentKey) {
      this.atmo.stepPrewarm();
      return;
    }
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
      const cloudy = look.weather === "changing" ? forecastCloud(time, this.weatherPace) : FIXED_WEATHER[look.weather].cloud;
      const elevation = sunElevation(hour, season);
      const key = environmentKey(elevation, look.weather, cloudy, season);
      if (key === currentKey) continue;
      if (step > 14 && !this.atmo.hasEnvironment(key) && this.atmo.beginPrewarm(key, hour, elevation, cloudy, season)) {
        this.prewarmFrom = currentKey;
        this.prewarmHourAt = this.hourJumpAt;
        this.prewarmSeasonAt = this.seasonAt;
        this.prewarmHourCycle = hourCycle;
        this.prewarmPaused = this.pauseActive;
      }
      return;
    }
  }

  private solidCameraHeight(x: number, z: number): number {
    return this.probe.cameraHeight(x, z);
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
    const road = this.land.road.at(this.s + Math.max(8, Math.abs(v) * 0.3), this.cameraRoad);
    const rig = this.followRig;
    const input = rig.input;
    input.x = carPos.x; input.y = carPos.y; input.z = carPos.z;
    input.yaw = this.yaw;
    input.slip = mode === "hood" ? 0 : Math.atan2(this.motion.vy, v);
    input.speed = v; input.length = this.car.length; input.roof = this.cameraRoof;
    input.grade = this.offRoad ? Math.tan(this.tiltP || 0) : road.grade;
    input.turn = this.motion.r;
    input.aspect = cam.aspect; input.far = mode === "far";
    input.orbitYaw = this.orbit.yaw; input.orbitPitch = this.orbit.pitch;
    rig.step(dt, snap);
    this.camYaw = rig.heading.value;

    if (mode === "hood") {
      if (snap) {
        this.gradeSpring.value = this.tiltP || 0; this.gradeSpring.velocity = 0;
        this.bonnetRoll.value = this.tiltR || 0; this.bonnetRoll.velocity = 0;
      } else {
        dampCritical(this.gradeSpring, this.tiltP || 0, 5, dt);
        dampCritical(this.bonnetRoll, this.tiltR || 0, 4, dt);
      }
      const pitch = this.gradeSpring.value;
      const yaw = this.yaw;
      const nose = this.bonnetEye.x;
      const height = this.bonnetEye.y * Math.cos(this.tiltR);
      const across = this.bonnetEye.y * Math.sin(this.tiltR);
      const along = Math.cos(this.tiltP) * nose - Math.sin(this.tiltP) * height;
      const eye = this.cameraPosition.set(carPos.x + Math.cos(yaw) * along - Math.sin(yaw) * across,
        carPos.y + Math.cos(this.tiltP) * height + Math.sin(this.tiltP) * nose,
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
        const future = this.land.road.at(this.s + Math.max(12, Math.abs(v) * duration * 0.5), this.cameraRoad);
        const side = future.curvature > 0 ? -1 : 1;
        const offset = side * ((future.halfWidth ?? 4.2) + (shot === "helicopter" ? 20 : 4));
        const pos = this.cinePosition;
        if (this.offRoad) {
          pos.set(carPos.x + Math.cos(this.yaw) * 30 - Math.sin(this.yaw) * offset, carPos.y,
            carPos.z + Math.sin(this.yaw) * 30 + Math.cos(this.yaw) * offset);
        } else {
          pos.set(future.x - Math.sin(future.heading) * offset, future.y, future.z + Math.cos(future.heading) * offset);
        }
        if (shot === "helicopter") {
          pos.set(carPos.x - Math.sin(this.yaw) * offset, carPos.y + 16, carPos.z + Math.cos(this.yaw) * offset);
        } else if (shot === "orbit") {
          pos.set(carPos.x - Math.cos(this.yaw + 0.6) * 18, carPos.y + 7, carPos.z - Math.sin(this.yaw + 0.6) * 18);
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
      const crest = this.land.road.at(this.s + Math.max(20, Math.abs(v) * 0.7), this.cameraRoad);
      want.y = Math.max(want.y, crest.y + up * 0.8);
      want.y = cameraFloor(want.y, this.cameraHeight(want.x, want.z), WATER_Y, 2);
      this.clearCamera(want, dt, snap);
      if (snap) cam.position.copy(want);
      else this.followSpring.step(cam.position, want, 3, dt);
      this.clearCamera(cam.position, dt, snap, true);
      this.camLook.copy(this.cameraAnchor);
      if (snap) { this.droneBank.value = 0; this.droneBank.velocity = 0; }
      else dampCritical(this.droneBank, THREE.MathUtils.clamp(this.motion.r * 0.18, -0.08, 0.08), 2, dt);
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
      const suspension = this.shakeAllowed ? THREE.MathUtils.clamp((this.bumpPitch?.value ?? 0) * 0.12, -0.002, 0.002) : 0;
      this.camera.rotateX(suspension + amplitude * Math.sin(this.time * 13.1));
      this.camera.rotateY(amplitude * 0.4 * Math.sin(this.time * 11.3 + 1.3));
    }
    if (this.shakeAllowed && (this.camMode === "chase" || this.camMode === "far" || this.camMode === "hood")) {
      const buffet = windBuffet(this.followRig.input.speed * 3.6, this.time);
      this.camera.rotateX(buffet);
      this.camera.rotateY(buffet * 0.45);
    }
    if (snap) this.jolt = 0;
    else this.jolt *= Math.exp(-12 * dt);
    if (this.shakeAllowed) this.camera.rotateX(this.jolt * 0.006 * Math.sin(this.time * 32));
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
      const heading = distance > 0.1 ? Math.atan2(dz, dx) : this.yaw + Math.PI;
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
    const along = dx * Math.cos(this.yaw) + dz * Math.sin(this.yaw);
    const across = -dx * Math.sin(this.yaw) + dz * Math.cos(this.yaw);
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
    const BOX = 26;
    const FALL = snow ? 1.2 : 14;
    const wrap = (v: number) => ((v % BOX) + BOX) % BOX - BOX / 2;
    // each drop has a fixed place in the world, wrapped into a box round the camera, so the
    // car drives through them; streaks slant back against its motion
    const fx = Math.cos(heading) * v * 0.025;
    const fz = Math.sin(heading) * v * 0.025;
    for (let i = 0; i < n; i++) {
      const phase = this.rainSeeds[i * 3 + 1] * Math.PI * 2;
      const px = c.x + wrap(this.rainSeeds[i * 3] * BOX - c.x + (snow ? Math.sin(this.time * 0.65 + phase) * 1.3 : 0));
      const pz = c.z + wrap(this.rainSeeds[i * 3 + 2] * BOX - c.z + (snow ? Math.cos(this.time * 0.45 + phase) * 0.8 : 0));
      const py = c.y - 6 + (1 - ((this.time * FALL) / BOX + this.rainSeeds[i * 3 + 1]) % 1) * BOX * 0.6;
      arr.set([px, py, pz, px + (snow ? 0 : fx * 0.6), py + (snow ? 0 : 0.32), pz + (snow ? 0 : fz * 0.6)], i * 6);
    }
    pos.needsUpdate = true;
  }

  dispose(): void {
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
    this.flames.dispose();
    this.skids.dispose();
    this.speedBlur.dispose();
    this.composer.dispose();
    this.renderer.dispose();
  }
}
