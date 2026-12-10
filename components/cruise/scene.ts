import * as THREE from "three";
import { drivingSeason, freshSnow, snowfallGrip, winterGrip, type Season } from "../../lib/cruise/seasons";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { bumpContact, cameraSway, roughHeight, stepSpring } from "../../lib/cruise/suspension";
import { easeHour, hourArc } from "../../lib/cruise/hourTransition";
import { roadPuddle, weatherAt, wetGrip } from "../../lib/cruise/forecast";
import { mulberry32 } from "../../lib/cruise/noise";
import { GroundProbe, type Footing } from "../../lib/cruise/ground";
import { UNDERSTEER, brakeLimit, chassisOf, looseResistance, stepHandling, surfaceGrip, steerLock, tractionLimit, type Aids, type Chassis, type Motion } from "../../lib/cruise/handling";
import { barrierAt } from "../../lib/cruise/barriers";
import { ROAD_VERSION, LANE_OFFSET, roadHalfAt, WATER_Y, rightOf, type RoadPoint } from "../../lib/cruise/road";
import { ResolutionGovernor } from "../../lib/cruise/resolution";
import { Landscape } from "../../lib/cruise/terrain";
import type { VehicleConfig } from "../../lib/vehicles/types";
import { Atmosphere, type Weather } from "./atmosphere";
import { buildCar, type CarModel } from "./carModel";
import { CarReflections } from "./carEnvironment";
import { Puffs } from "./particles";
import { World, type Range } from "./world";
import { ExhaustFlames, SkidMarks } from "./effects";
import { KEEP_BEHIND, Progress, WrongWay } from "../../lib/cruise/progress";

export type CameraMode = "chase" | "far" | "hood" | "drone" | "cinematic";
export const CAMERA_MODES: CameraMode[] = ["chase", "far", "hood", "drone", "cinematic"];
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
  season?: Season;
  seasonCycle?: boolean;
  hour: number;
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
  private readonly bloom: UnrealBloomPass;
  private readonly land: Landscape;
  private readonly world: World;
  private readonly atmo: Atmosphere;
  private car: CarModel;
  private readonly reflections = new CarReflections();
  private readonly carRoot = new THREE.Group();
  // (a dipped beam: a narrow cone with a soft edge, so the road a few metres ahead isn't floodlit)
  private readonly beams = Array.from({ length: 2 }, () => new THREE.SpotLight(0xfff1dc, 0, 140, 0.31, 0.75, 1.3));
  private beamOrigins: THREE.Vector3[] = [];
  private readonly rain: THREE.LineSegments<THREE.BufferGeometry, THREE.LineBasicMaterial>;
  private readonly snow: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private snowCover = 0;
  private readonly rainSeeds: Float32Array;
  private readonly pt: RoadPoint = { x: 0, y: 0, z: 0, heading: 0, curvature: 0, grade: 0 };

  /** Distance along the road of the nearest road point (where the world is laid out from), m. */
  s: number;
  /** The autopilot is steering (along its lane); otherwise the driver steers, wherever they like. */
  private autoSteer = false;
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
  private cine: { pos: THREE.Vector3; s: number; fov: number } | null = null;
  private readonly rand = mulberry32(77);
  private lastHour = NaN;
  private lastWeather: Weather | null = null;
  private season: Season = "summer";
  private seasonStart = "summer";
  private seasonAt = 0;
  private seasonCycle = false;
  private shownHour = 12.5;
  private requestedHour = NaN;
  private hourFrom = 12.5;
  private hourAt = 0;
  private readonly camLook = new THREE.Vector3();
  private readonly cameraForward = new THREE.Vector3();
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
  private fovBase = 58;
  private dpr = 1;
  private size = { w: 1, h: 1 };
  private camMode: CameraMode = "chase";

  constructor(canvas: HTMLCanvasElement, cfg: VehicleConfig, private readonly seed: number) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
    // Shader diagnostics can stall the driver on first use.
    this.renderer.debug.checkShaderErrors = process.env.NODE_ENV !== "production";
    this.renderer.toneMapping = THREE.NeutralToneMapping; // keeps the colours (AgX greyed the whole day out)
    this.renderer.toneMappingExposure = 1.1;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false;

    this.land = new Landscape(seed);
    this.world = new World(this.land, this.renderer.capabilities.getMaxAnisotropy());
    this.probe = new GroundProbe(this.land);
    this.world.onRoadGrew = () => this.probe.reset();
    this.atmo = new Atmosphere(this.renderer);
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
    for (const beam of this.beams) this.scene.add(beam, beam.target);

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
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());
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
    const left = this.world.warmStep(this.fx, this.fz, this.s, budgetMs);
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
    await this.world.prepareTextures(this.renderer);
    const samples = this.world.shaderSamples();
    samples.position.copy(this.carRoot.position);
    this.scene.add(samples);
    // the headlight beams are only in the scene after dark (two spotlights cost every pixel by
    // day), so build the shaders both with and without them: switching is then just a lookup
    const shown = this.beams.map((b) => b.visible);
    try {
      for (const on of [true, false]) {
        for (const beam of this.beams) beam.visible = on;
        await this.renderer.compileAsync(this.scene, this.camera);
        if (!draw) continue;
        // without parallel compiling the programs only link when first drawn: draw once now, while
        // the loading screen still covers it, rather than on the first frame you can drive
        this.atmo.warmFlare(this.scene, this.camera);
        this.composer.render(0);
      }
    } catch {
      /* the first frame compiles them instead */
    } finally {
      this.beams.forEach((b, i) => (b.visible = shown[i]));
      this.scene.remove(samples);
      for (const mesh of samples.children) if (mesh instanceof THREE.InstancedMesh) mesh.dispose();
      (samples.children[0] as THREE.Mesh).geometry.dispose();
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
    this.reflections.attach(inner);
    this.flames?.dispose();
    this.flames = new ExhaustFlames(this.car.exhausts);
    this.car.body.add(this.flames.group);
    const lamps = this.car.headlights;
    const mean = (points: THREE.Vector3[]) => points.reduce((sum, p) => sum.add(p), new THREE.Vector3()).divideScalar(points.length);
    const left = lamps.filter((p) => p.z < -0.19);
    const right = lamps.filter((p) => p.z > 0.19);
    this.beamOrigins = left.length && right.length ? [mean(left), mean(right)] : lamps.length ? [mean(lamps)] : [];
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
    // the light is worked out again next frame (shadows and glow go with it)
    this.lastHour = NaN;
  }

  /** Uses the actual drawn-frame interval, before the simulation clamps a long step. */
  pace(frameMs: number, targetMs: number): void {
    const next = this.resolution.sample(frameMs, targetMs);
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
  get grade(): number {
    return this.airborne ? 0 : Math.tan(this.tiltP);
  }

  /** Underfoot in free roam: what slows the car (grass, dirt, water) and whether it's run into deep water. */
  get surface(): { offRoad: boolean; depth: number; blocked: boolean; slide: number } {
    const f = this.footing;
    return { offRoad: !!f && !f.road, depth: f ? f.depth : 0, blocked: this.blocked, slide: this.slide };
  }

  /** The road ahead, for a driver (or the autopilot) choosing a speed: tightest bend within `ahead` m. */
  bendAhead(ahead: number): { curvature: number; at: number }[] {
    const out: { curvature: number; at: number }[] = [];
    if (this.offRoad) return out; // off the road there are no bends to read: just the set speed
    for (let x = 0; x <= ahead; x += 10) out.push({ curvature: Math.abs(this.land.road.curvatureAt(this.s + x)), at: x });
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

  private framePaused(dt: number, drive: Drive, look: Look): void {
    if (look.hour !== this.requestedHour) this.previewHour = true;
    if (this.previewHour) this.lookTime += Math.min(Math.max(dt, 0), 0.1);
    this.applyLook(look, false);
    if (this.pauseMotion) this.pauseAngle += Math.min(Math.max(dt, 0), 0.1) * 0.075;
    const car = this.carRoot.position;
    const radius = Math.max(7, this.car.length * 1.9);
    this.camera.position.set(car.x + Math.cos(this.pauseAngle) * radius, car.y + radius * 0.38, car.z + Math.sin(this.pauseAngle) * radius);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(car.x, car.y + 0.65, car.z);
    this.camera.fov = this.fovBase;
    this.camera.updateProjectionMatrix();
    this.updateLights(drive);
    this.updateRain(this.weather.snow || this.weather.rain, Math.abs(drive.speedKmh) / 3.6, this.yaw);
    this.world.update(this.camera.position.x, this.camera.position.z, this.s);
    this.atmo.follow(this.camera.position, car, this.time);
    this.renderer.shadowMap.needsUpdate = true;
    if (this.bloomOn) this.composer.render(0);
    else this.renderer.render(this.scene, this.camera);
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
    this.snowCover = this.season === "winter" ? freshSnow(this.snowCover, this.weather.snow ?? 0, dt) : 0;
    this.world.setSnow(this.snowCover);
    this.drive(drive, signedV, dt);
    const accel = dt > 0 ? (v - this.prevV) / dt : 0;
    this.accelSm = damp(this.accelSm, accel, 3, dt);
    this.prevV = v;
    // the body on its springs: squats under power, dives on the brakes
    // (about a degree and a half nose-down under hard braking: a real car's dive)
    const pitchTarget = THREE.MathUtils.clamp(accel * (drive.reverse ? -0.0028 : 0.0028), -0.026, 0.018);
    this.pitchVel += ((pitchTarget - this.pitch) * 140 - this.pitchVel * 14) * dt;
    this.pitch += this.pitchVel * dt;

    this.place(dt, drive);
    const heading = this.yaw;
    this.world.update(this.camera.position.x, this.camera.position.z, this.s);
    this.updateLights(drive);
    this.placeCamera(dt, look.camera, v, false);
    this.updateRain(this.weather.snow || this.weather.rain, v, heading);
    this.world.animate(this.time, look.weather === "changing" ? this.weather.cloud * 0.3 + this.weather.rain * 0.7 : look.weather === "rain" ? 1 : look.weather === "fog" ? 0.25 : 0);
    this.kickUp(dt, v);
    this.flames.update(dt, this.time, Math.abs(v));
    this.layRubber(v, drive);
    this.followProgress(dt, v, (drive.reverse ? -1 : 1) * (signedV < 0 ? -1 : 1));
    this.puffs.update(dt, 0.3 + 0.7 * (1 - this.atmo.light.night), this.size.h * this.renderer.getPixelRatio(), this.camera.fov);
    this.atmo.follow(this.camera.position, this.carRoot.position, this.time);
    this.renderer.shadowMap.needsUpdate = true;
    if (this.bloomOn) this.composer.render(dt);
    else this.renderer.render(this.scene, this.camera);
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
    if (over > 0 && !this.chassis.bike) {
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
    const f = this.probe.at(nx, nz);
    const was = this.lastD;
    this.lastD = f.d;
    if (!Number.isFinite(f.d) || !Number.isFinite(was)) return null;
    const side = (Math.abs(was) > 0.01 ? Math.sign(was) : Math.sign(f.d)) as 1 | -1;
    if (!this.world.barriers.has(f.s, side)) return null;
    // high enough off the ground, it sails over the rail
    if (this.airborne && this.carY - f.y > 1.1) return null;
    const half = this.chassis.bike ? 0.4 : this.car.width / 2 + 0.08;
    const inner = barrierAt(f.s) - half;
    const outer = barrierAt(f.s) + half;
    const a0 = Math.abs(was);
    const a1 = side * f.d; // how far out on that side it would be
    let target: number;
    if (a0 <= inner + 0.02 && a1 > inner) target = inner;
    else if (a0 >= outer - 0.02 && a1 < outer) target = outer;
    else return null;
    const p = this.land.road.at(f.s, this.pt);
    const [rx, rz] = rightOf(p.heading);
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
      this.jolt = Math.max(this.jolt, Math.min(1, knock / 8));
      // sparks off the steel where it touched
      const sparks = Math.min(40, 2 + into * 3 + v * 0.1);
      const at = new THREE.Vector3(cx + ox * half * (target === inner ? 1 : -1), 0, cz + oz * half * (target === inner ? 1 : -1));
      at.y = this.probe.at(at.x, at.z).y + 0.5;
      for (let i = 0; i < sparks; i++) {
        const r = () => (this.rand() - 0.5) * 2;
        this.puffs.emit(at.x, at.y, at.z, tx * along * 0.4 + r() * 2.5, 1.5 + this.rand() * 3, tz * along * 0.4 + r() * 2.5, 0.25 + this.rand() * 0.3, 0.06, SPARK, 1);
      }
    }
    return [cx, cz];
  }

  /**
   * The road round the car for the map: points every 10 m from a little behind to well ahead
   * (x, z, curvature, and which sides have a rail: bit 1 left, bit 2 right), and where the car
   * is and which way it's pointing.
   */
  route(behind = 200, ahead = 1600): { x: number; z: number; yaw: number; pts: Float32Array; from: number; s: number } {
    const road = this.land.road;
    // (none of the closed road behind)
    const from = Math.max(0, this.s - behind, this.progress.boundary);
    const n = Math.floor((ahead + (this.s - from)) / 10) + 1;
    const pts = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const sAt = from + i * 10;
      const p = road.at(sAt, this.pt);
      pts[i * 4] = p.x;
      pts[i * 4 + 1] = p.z;
      pts[i * 4 + 2] = p.curvature;
      pts[i * 4 + 3] = this.world.barriers.cell(Math.floor(sAt / 10));
    }
    return { x: this.fx, z: this.fz, yaw: this.yaw, pts, from, s: this.s };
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

  private updateLights(drive: Drive) {
    const night = this.atmo.light.night;
    const dim = Math.max(night, this.atmo.light.wet * 0.6);
    this.car.tail.emissiveIntensity = this.formula
      ? (drive.ignition ? 0.05 + this.atmo.light.wet * 2.5 : 0.05)
      : (drive.ignition ? 0.35 + dim * 1.4 : 0.05) + drive.brake * 3.2;
    this.car.head.emissiveIntensity = drive.ignition ? 0.6 + dim * 4 : 0.05;
    // the headlights' beam on the road ahead
    const on = drive.ignition ? dim : 0;
    // (dipped beams: enough to read the road well ahead without whiting out the tarmac at the bumper)
    for (let i = 0; i < this.beams.length; i++) {
      const beam = this.beams[i];
      const lamp = this.beamOrigins[i];
      beam.visible = Boolean(lamp) && on > 0.02;
      if (!beam.visible) continue;
      beam.intensity = on * 380 / this.beamOrigins.length;
      beam.position.copy(this.car.body.localToWorld(tmpV.set(lamp.x + 0.03, lamp.y, lamp.z)));
      beam.target.position.copy(this.car.body.localToWorld(tmpV.set(lamp.x + 45, lamp.y - 1.6, lamp.z)));
      beam.target.updateMatrixWorld();
    }
  }

  private applyLook(look: Look, force: boolean) {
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
    this.weather = weatherAt(look.weather, this.seed, this.time, season);
    this.lastHour = this.shownHour;
    this.lastWeather = look.weather;
    this.atmo.set(this.shownHour, look.weather, this.scene, season, this.weather);
    const L = this.atmo.light;
    this.reflections.setLight(L.elevation, this.atmo.hemi.color);
    this.world.setLight(L.wet, L.night);
    const glow = THREE.MathUtils.smoothstep(L.night, 0, 0.3);
    this.bloom.strength = (0.2 + L.night * 0.22) * Math.max(glow, L.wet);
    this.bloomOn = this.bloomAllowed && this.bloom.strength > 0.02;
  }

  private placeCamera(dt: number, mode: CameraMode, v: number, snap: boolean) {
    if (mode !== this.camMode) {
      this.camMode = mode;
      this.cine = null;
      snap = true;
    }
    const cam = this.camera;
    const car = this.carRoot;
    car.updateMatrixWorld();
    if (mode !== "chase" && mode !== "far") this.lastCarPos.copy(car.position);
    if (snap) this.lastCarPos.copy(car.position);
    const fwd = this.cameraForward.set(1, 0, 0).transformDirection(car.matrixWorld);
    fwd.y = 0;
    fwd.normalize();
    const carPos = car.position;
    const tall = this.car.width < 1 ? 1.1 : 0.9;

    if (mode === "hood") {
      // high and forward enough that the bonnet is a strip at the bottom, not half the picture
      const eye = this.car.root.localToWorld(this.cameraPosition.set(this.car.length * (this.car.width < 1 ? 0.45 : 0.66), this.car.width < 1 ? 1.45 : 1.3, 0));
      cam.position.copy(eye);
      cam.up.set(0, 1, 0);
      const ahead = this.car.root.localToWorld(this.cameraTarget.set(this.car.length + 30, 0.95, 0));
      this.camLook.copy(ahead);
      cam.lookAt(this.camLook);
      cam.fov = damp(cam.fov, this.fovBase + 10 + v * 0.06, 3, dt || 1);
      cam.updateProjectionMatrix();
      return;
    }

    if (mode === "cinematic") {
      // a camera by the road ahead; the car drives up to it and past, then the next one is set up
      const passed = this.cine && (this.offRoad ? fwd.dot(this.cameraTarget.copy(carPos).sub(this.cine.pos)) > 28 || carPos.distanceTo(this.cine.pos) > 320 : this.s > this.cine.s + 28);
      if (!this.cine || passed) {
        const ahead = 70 + this.rand() * 60;
        const side = this.rand() < 0.5 ? -1 : 1;
        const high = this.rand() < 0.25;
        // low shots stand clear of the grass; high ones look down on a bend
        const lift = high ? 8 + this.rand() * 7 : 1.6 + this.rand() * 2;
        let pos: THREE.Vector3;
        if (this.offRoad) {
          // ahead of wherever the car is pointing, off to one side, standing on the ground
          const off = side * (8 + this.rand() * 18);
          const x = carPos.x + fwd.x * ahead - fwd.z * off;
          const z = carPos.z + fwd.z * ahead + fwd.x * off;
          pos = new THREE.Vector3(x, Math.max(this.probe.at(x, z).y, WATER_Y) + lift, z);
        } else {
          const p = this.land.road.at(this.s + ahead);
          const [rx, rz] = rightOf(p.heading);
          const off = side * (p.halfWidth! + 3 + this.rand() * 8);
          const x = p.x + rx * off;
          const z = p.z + rz * off;
          pos = new THREE.Vector3(x, Math.max(p.y, this.probe.at(x, z).y) + lift, z);
        }
        // how many metres of the scene the frame spans round the car: tight, or with some road
        this.cine = { pos, s: this.s + ahead, fov: high ? 18 : 5.5 + this.rand() * 4.5 };
        snap = true;
      }
      cam.position.copy(this.cine.pos);
      const target = this.cameraTarget.copy(carPos).add(tmpV.set(0, tall * 0.7, 0));
      if (snap) this.camLook.copy(target);
      else this.camLook.lerp(target, 1 - Math.exp(-dt * 8));
      cam.lookAt(this.camLook);
      // zoom so the car keeps the same size in the frame from far off to close by
      const dist = cam.position.distanceTo(carPos);
      cam.fov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(2 * Math.atan(this.cine.fov / (2 * dist))), 5, 60);
      cam.updateProjectionMatrix();
      return;
    }

    // chase, far and drone follow the way the car is travelling (its heading plus any slide),
    // turning a moment after it does, so a bend or a slide shows the car a little from the side
    const v2 = Math.max(v, 3);
    const travel = this.yaw + Math.atan2(this.motion.vy, v2) * 0.5;
    // brisk round town, floatier at speed so a quick correction doesn't jerk the picture
    const follow = mode === "drone" ? 2 : THREE.MathUtils.lerp(4.5, 2.4, THREE.MathUtils.clamp((v - 15) / 30, 0, 1));
    if (snap) this.camYaw = travel;
    else this.camYaw += wrapAngle(travel - this.camYaw) * (1 - Math.exp(-follow * dt));
    const settle = this.time - this.orbit.at > 2.5;
    if (settle) {
      this.orbit.yaw = damp(this.orbit.yaw, 0, 2, dt || 1);
      this.orbit.pitch = damp(this.orbit.pitch, 0, 2, dt || 1);
    }
    // a tall, narrow screen crops the sides: stand further back and higher so the car still fits
    const narrow = Math.pow(THREE.MathUtils.clamp(1.25 / cam.aspect, 1, 2.6), 0.85);
    const size = (this.car.length - 4.5) * 0.6;
    const [baseBack, baseUp] = mode === "far" ? [8.6, 3.1] : mode === "drone" ? [16, 17] : [5.6, 2.05];
    // a little further back while it pulls hard, closer as it brakes: you feel the speed
    const surge = mode === "drone" ? 0 : THREE.MathUtils.clamp(this.accelSm * 0.12, -0.5, 0.9);
    const back = (baseBack + Math.min(v, 70) * (mode === "far" ? 0.02 : 0.012) + size + surge) * narrow;
    const up = baseUp * Math.pow(narrow, 1.15);
    const yaw = this.camYaw + Math.PI + this.orbit.yaw;
    const pitch = Math.atan2(up, back) + this.orbit.pitch;
    const r = Math.hypot(up, back);
    const want = this.cameraPosition.set(
      carPos.x + Math.cos(yaw) * Math.cos(pitch) * r,
      carPos.y + Math.sin(pitch) * r,
      carPos.z + Math.sin(yaw) * Math.cos(pitch) * r,
    );
    // never down in the ground (or a hillside): at least a metre over whatever is under the camera
    want.y = Math.max(want.y, this.probe.at(want.x, want.z).y + 1, WATER_Y + 0.5);
    if (snap) cam.position.copy(want);
    else {
      cam.position.x = want.x;
      cam.position.z = want.z;
      // height eases, so bumps and crests don't shake the picture
      cam.position.y = damp(cam.position.y, want.y, 6, dt);
    }
    // aim past the car, so it sits in the lower third with the road opening up over it
    // swung round the car, it looks at the car itself, not down the road behind or beside it
    const orbiting = Math.min(1, Math.abs(this.orbit.yaw) / 0.5 + Math.abs(this.orbit.pitch) / 0.5);
    const ahead = (mode === "drone" ? 6 : (mode === "far" ? 9 : 7) + Math.min(v, 50) * 0.08) * (1 - orbiting);
    const look = this.cameraTarget.copy(carPos).add(tmpV.set(Math.cos(this.camYaw) * ahead, mode === "drone" ? 0 : tall * 1.05, Math.sin(this.camYaw) * ahead));
    if (snap) this.camLook.copy(look);
    else this.camLook.lerp(look, 1 - Math.exp(-dt * 14));
    this.lastCarPos.copy(carPos);
    cam.lookAt(this.camLook);
    // A slow, small sway lets the body ride the bumps without shaking the view.
    if (mode !== "drone" && dt) {
      const sway = cameraSway(this.time, v, !!this.footing && !this.footing.road);
      this.jolt = Math.max(0, this.jolt - dt * 3);
      const impact = Math.min(0.006, this.jolt * 0.006);
      cam.rotateX(sway[0] + impact * Math.sin(this.time * 9));
      cam.rotateY(sway[1]);
    }
    // the faster you go, the wider it opens up
    const fov0 = this.fovBase + (mode === "far" ? -8 : mode === "drone" ? -13 : 0);
    cam.fov = damp(cam.fov, fov0 + Math.min(v, 80) * 0.18, 2, dt || 1);
    cam.updateProjectionMatrix();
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
    this.world.dispose();
    this.atmo.dispose();
    this.rain.geometry.dispose();
    this.rain.material.dispose();
    this.snow.geometry.dispose();
    this.snow.material.dispose();
    this.puffs.dispose();
    this.flames.dispose();
    this.skids.dispose();
    this.composer.dispose();
    this.renderer.dispose();
  }
}
