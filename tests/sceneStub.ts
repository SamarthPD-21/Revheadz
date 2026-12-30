import { Color, Group, Matrix4, PerspectiveCamera, Quaternion, Scene, Vector3 } from "three";
import { SURFACE_TIERS } from "../lib/cruise/surfaceContact";
import { CAR_DETAIL } from "../lib/cruise/carDetail";
import type { CameraMode } from "../components/cruise/cameraMode";
import { FrameTimings } from "../components/cruise/frameTimings";
import { GraphicsDiagnostics } from "../lib/cruise/graphicsDiagnostics";
import { FeatureGovernor } from "../lib/cruise/graphicsQuality";
import { CruiseScene, type Drive, type Look, type RoadWarning } from "../components/cruise/scene";
import { CameraObstruction, CameraSpring, FollowRig, type FilmShot } from "../lib/cruise/camera";
import { CarBody, type Impact } from "../lib/cruise/carBody";
import { createPose, type CarPose } from "../lib/cruise/carPose";
import { FIXED_WEATHER, forecastCycle, type Forecast, type Weather } from "../lib/cruise/forecast";
import type { Footing } from "../lib/cruise/ground";
import type { Aids, Chassis, Motion } from "../lib/cruise/handling";
import type { Beam, Headlights } from "../lib/cruise/headlights";
import { mulberry32 } from "../lib/cruise/noise";
import type { Progress } from "../lib/cruise/progress";
import type { Road, RoadPoint } from "../lib/cruise/road";
import type { RoadFeedback } from "../lib/cruise/roadFeel";
import type { Season } from "../lib/cruise/seasons";
import { ShadowDirty } from "../lib/cruise/shadowDirty";
import type { Stance, WheelContacts, WheelSpot } from "../lib/cruise/stance";
import { makeViewMasks } from "../lib/cruise/visibility";

const spring = () => ({ value: 0, velocity: 0 });
const roadPoint = (): RoadPoint => ({ x: 0, y: 0, z: 0, heading: 0, curvature: 0, grade: 0 });
const footing = (): Footing => ({ y: 0, road: false, s: 0, d: 0, dry: 0, depth: 0 });

/** A plain rear-drive saloon with no aids, for tests that don't care which car it is. */
const plainChassis = (): Chassis => ({
  massKg: 1500, wheelbase: 2.6, front: 0.5, rearDrive: 1, bike: false, tyre: 1, offRoad: 0.85, downforce: 0,
  cgHeight: 0.5, aids: { abs: false, tc: false, esc: false }, compliance: 0, rollFront: 0.5, track: 1.55, diff: "lsd", along: 1,
});

/** What the scene's own field initialisers would set, less anything that needs a graphics context. */
function neutral() {
  const cinePosition = new Vector3();
  return {
    scene: new Scene(),
    camera: new PerspectiveCamera(60, 1, 0.1, 9000),
    timings: new FrameTimings(),
    diagnostics: new GraphicsDiagnostics(),
    featureGovernor: new FeatureGovernor(),
    shadowDirty: new ShadowDirty(40),
    shadowInputs: new Float64Array(40),
    gpuTimer: null,
    planar: { captures: 0, reflectionFrustum: makeViewMasks().reflection, off() {}, prepare() { return false; }, update() {} },
    programWatch: null,
    envWatch: null,
    watchFrame: 0,
    viewMasks: makeViewMasks(),
    _camDir: new Vector3(),
    projView: new Matrix4(),
    carRoot: new Group(),
    car: { length: 4.5, width: 1.9, wheelbaseMid: 0.33, body: new Group(), wheels: [], exhausts: [] },
    bodyPose: createPose(0),
    headlights: "auto" as Headlights,
    beam: "low" as Beam,
    glare: 0,
    carDetail: CAR_DETAIL.medium,
    beamOrigin: null as Vector3 | null,
    snowCover: 0,
    pt: roadPoint(),
    seed: 1,

    gripConditions: { wet: 0, lightWet: 0, winter: false, snowCover: 0 },
    probe: {
      at: (x: number, z: number, out: Footing = footing()): Footing => Object.assign(out, footing(), { road: true, s: x, d: z }),
      cameraHeight: () => 0,
      reset() {},
    },
    pivot: new Vector3(),
    flames: { update() {}, burst() {}, dispose() {} },
    skids: { lay() {}, lift() {}, clear() {}, setTime() {}, setTier() {} },
    rubberAt: new Vector3(),
    cameraRoof: 1.8,
    bonnetEye: new Vector3(1, 1.4, 0),
    rubberFwd: new Vector3(),
    puffFwd: new Vector3(),
    puffAt: new Vector3(),
    turned: new Vector3(),
    puffs: { emit() {}, update() {}, cull() {}, clear() {} },
    surfaceTier: SURFACE_TIERS.medium,
    gritDue: 0,
    surfaceLook: { color: new Color(), opacity: 0, size: 0, life: 0 },
    smoke: {
      spend: () => 0, spendSurface: () => 0, spendExhaust: () => 0,
      emit() {}, update() {}, cull() {}, light() {}, lamps() {}, setTier() {}, clear() {}, dispose() {},
    },
    exhaustSmoke: { update: () => 0, pop() {} },
    smokeAt: new Vector3(),
    smokeAway: new Vector3(),
    smokeRand: mulberry32(131),
    camYaw: 0,
    time: 0,
    lookTime: 0,
    previewHour: false,

    pauseActive: false,
    resumeFrame: false,
    pauseMotion: false,
    pauseAngle: 0,
    pauseCamera: null as { position: Vector3; quaternion: Quaternion; up: Vector3; fov: number } | null,
    weather: { ...FIXED_WEATHER.clear } as Forecast,
    orbit: { yaw: 0, pitch: 0, at: -10 },
    cine: null as { pos: Vector3; until: number; shot: FilmShot } | null,
    cinePosition,
    cineState: { pos: cinePosition, until: 0, side: 1, shot: "trackside" as FilmShot },
    followRig: new FollowRig(),
    followSpring: new CameraSpring(),
    lookSpring: new CameraSpring(),
    bonnetRoll: spring(),
    droneBank: spring(),
    gradeSpring: spring(),
    cameraRoad: roadPoint(),
    cameraAnchor: new Vector3(),
    cameraHeight: (): number => 0,
    cameraArm: 1,
    obstruction: new CameraObstruction(),
    previousCameraRotation: new Quaternion(),
    previousCameraPosition: new Vector3(),
    cameraForward: new Vector3(),
    cameraCarRotation: new Quaternion(),
    lookOffset: new Vector3(),
    camLook: new Vector3(),
    cameraTarget: new Vector3(),
    cameraPosition: new Vector3(),
    lastCarPos: new Vector3(),
    shakeAllowed: true,
    rand: mulberry32(77),
    lastHour: NaN,
    lastWeather: null as Weather | null,
    season: "summer" as Season,
    seasonStart: "summer" as Season,
    seasonAt: 0,
    seasonCycle: false,
    shownHour: 12.5,
    requestedHour: NaN,
    hourFrom: 12.5,
    hourAt: 0,
    weatherCycle: forecastCycle(1),
    environmentSearchAt: 0,
    prewarmFrom: NaN,
    prewarmHourAt: NaN,
    hourJumpAt: NaN,
    prewarmSeasonAt: NaN,
    prewarmHourCycle: false,
    prewarmPaused: false,
    environmentFrameAt: 0,
    environmentFrameBudget: 0,
    environmentFrameCost: Infinity,
    quality: 1,
    fovBase: 60,
    dpr: 1,
    size: { w: 1, h: 1 },
    camMode: "chase" as CameraMode,
    acousticSample: { overhead: Infinity, wall: Infinity, passing: Infinity },
    routeOut: { x: 0, z: 0, yaw: 0, pts: new Float32Array(0), count: 0, from: 0, s: 0 },
  };
}

/** What the scene has handed over to the car's body, by the names the scene had for it. */
interface Travel extends Stance {
  fx: number;
  fz: number;
  yaw: number;
  s: number;
  lane: number;
  motion: Motion;
  footing: Footing | null;
  chassis: Chassis;
  autoSteer: boolean;
  lastSteerAt: number;
  glance: { yaw: number; t: number } | null;
  lastD: number;
  impact: Impact | null;
  jolt: number;
  slide: number;
  spin: number;
  blocked: boolean;
  progress: Pick<Progress, "reached" | "boundary" | "line" | "advance" | "ahead" | "isBehind" | "directionAt">;
  warning: RoadWarning;
  distance: number;
  wheelSpots: readonly WheelSpot[];
  formula: boolean;
  contacts: WheelContacts;
  accelSm: number;
  prevV: number;
  roadFeedback: RoadFeedback;
  aids: Aids | null;
  suspension: NonNullable<Stance["suspension"]>;
}
/** The body's own name for each of those. */
const ON_BODY: Record<keyof Travel, string> = {
  fx: "x", fz: "z", yaw: "yaw", s: "s", lane: "lane", motion: "motion", footing: "footing", chassis: "chassis",
  autoSteer: "autoSteer", lastSteerAt: "lastSteerAt", glance: "glance", lastD: "lastD", impact: "impact", jolt: "jolt",
  slide: "slide", spin: "spin", blocked: "blocked", progress: "progress", warning: "warning", distance: "distance",
  y: "y", vy: "vy", airborne: "airborne", tiltP: "tiltP", tiltR: "tiltR", pitch: "pitch", pitchVel: "pitchVel", roll: "roll",
  heave: "heave", bumpPitch: "bumpPitch", bumpRoll: "bumpRoll", wheelSpots: "wheelSpots", formula: "formula", contacts: "contacts",
  accelSm: "accelSm", prevV: "prevV", roadFeedback: "roadFeedback", aids: "aids", suspension: "suspension",
};

/** A level road along x, for tests that bring none of their own. */
const flatRoad = {
  at: (s: number, out: RoadPoint = roadPoint()): RoadPoint => Object.assign(out, roadPoint(), { x: s }),
  curvatureAt: () => 0,
  ensure() {},
} as unknown as Road;

/** The parts of a scene its body is built from. */
interface Around {
  land?: { road?: Road; hills?(x: number, z: number): number; supportHeight?(x: number, z: number): number };
  probe: { at(x: number, z: number, out: Footing): Footing };
  world?: { barriers?: { has(s: number, side: 1 | -1): boolean } };
  car?: { length: number; width: number };
}

/**
 * A body for a scene without its constructor, at rest at the start of a level road that is never
 * closed. It looks up the scene's land, probe, rails and car each time, so a test can change them.
 */
function bodyOf(around: Around): CarBody {
  const body = new CarBody(
    {
      get road() { return around.land?.road ?? flatRoad; },
      hills: (x, z) => around.land?.hills?.(x, z) ?? 0,
      supportHeight: (x, z) => around.land?.supportHeight?.(x, z) ?? 0,
    },
    { at: (x, z, out) => around.probe.at(x, z, out) },
    { has: (s, side) => around.world?.barriers?.has(s, side) ?? false },
    plainChassis(),
    { get length() { return around.car?.length ?? 4.5; }, get width() { return around.car?.width ?? 1.9; } },
    0,
  );
  const progress: Travel["progress"] = {
    reached: 0, boundary: 0, line: { x: 0, z: 0, ax: 1, az: 0 },
    advance: () => false, ahead: () => Infinity, isBehind: () => false, directionAt: () => [1, 0],
  };
  return Object.assign(body, { x: 0, z: 0, progress });
}

/** The pose of a body as it is at any moment, for a scene that hasn't placed its model yet. */
function livePose(body: CarBody): CarPose {
  return {
    get x() { return body.x; },
    get y() { return body.y + body.roadShake; },
    get z() { return body.z; },
    get yaw() { return body.yaw; },
    get tiltP() { return body.tiltP; },
    get tiltR() { return body.tiltR; },
    get roll() { return body.roll; },
    get pitch() { return body.pitch; },
    get heave() { return body.heave.value; },
    get bumpPitch() { return body.bumpPitch.value; },
    get bumpRoll() { return body.bumpRoll.value; },
    get steer() { return body.motion.delta; },
    wheels: [],
  };
}

/** The scene's private methods, and the body's rail check and ground, for tests that call them directly. */
interface Methods {
  drive(drive: Drive, dt: number): void;
  place(): void;
  pose(): void;
  applyPose(pose: CarPose): void;
  placeCamera(dt: number, mode: CameraMode, v: number, snap: boolean): void;
  bodyInWeather(): CarBody;
  ground(): { name: string; mu: number; loose: boolean };
  railCheck(nx: number, nz: number, wx: number, wz: number, v: number): [number, number] | null;
  updateLights(drive: Drive): void;
  updateRain(rain: number, speed: number, heading: number): void;
  applyLook(look: Look, force: boolean): void;
}

type Neutral = ReturnType<typeof neutral> & Travel & Methods & { body: CarBody; applied: CarPose };
/** The scene's private side: neutral values and methods, with the test's own fields in place of theirs. */
export type SceneState<F> = Omit<Neutral, keyof F> & F;

/**
 * A cruise scene without its constructor (so without a graphics context): the real methods over
 * neutral fields, with the given ones put in place of them. `scene` is the public side of it and
 * `state` the same object with its private fields in reach, those of its body among them.
 */
export function sceneStub<F extends object>(fields: F): { scene: CruiseScene; state: SceneState<F> } {
  const scene: CruiseScene = Object.create(CruiseScene.prototype);
  const body = bodyOf(scene as unknown as Around);
  const kept = body as unknown as Record<string, unknown>;
  for (const [name, own] of Object.entries(ON_BODY)) {
    Object.defineProperty(scene, name, { configurable: true, enumerable: true, get: () => kept[own], set: (value: unknown) => { kept[own] = value; } });
  }
  // (wheels are fitted, not just put there: the body keeps how far each has dropped and turned)
  Object.defineProperty(scene, "wheelSpots", {
    configurable: true, enumerable: true, get: () => body.wheelSpots,
    set: (spots: readonly WheelSpot[]) => body.fitWheels(spots, Boolean(kept.formula)),
  });
  Object.assign(scene, neutral(), {
    body, applied: livePose(body),
    railCheck: (...step: Parameters<Methods["railCheck"]>) => (body as unknown as Methods).railCheck(...step),
    ground: () => ((scene as unknown as Methods).bodyInWeather() as unknown as Methods).ground(),
  }, fields);
  Object.assign(scene, { bodyPose: createPose(body.wheelSpots.length) });
  return { scene, state: scene as unknown as SceneState<F> };
}
