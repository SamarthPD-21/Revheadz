import { Group, PerspectiveCamera, Quaternion, Scene, Vector3 } from "three";
import type { CameraMode } from "../components/cruise/cameraMode";
import { FrameTimings } from "../components/cruise/frameTimings";
import { CruiseScene, type Drive, type Look, type RoadWarning } from "../components/cruise/scene";
import { CameraObstruction, CameraSpring, FollowRig, type FilmShot } from "../lib/cruise/camera";
import { FIXED_WEATHER, type Forecast, type Weather } from "../lib/cruise/forecast";
import type { Footing } from "../lib/cruise/ground";
import type { Aids, Chassis, Motion } from "../lib/cruise/handling";
import type { Beam, Headlights } from "../lib/cruise/headlights";
import { mulberry32 } from "../lib/cruise/noise";
import { WrongWay } from "../lib/cruise/progress";
import { LANE_OFFSET, type RoadPoint } from "../lib/cruise/road";
import { RoadFeedback } from "../lib/cruise/roadFeel";
import type { Season } from "../lib/cruise/seasons";
import { ShadowDirty } from "../lib/cruise/shadowDirty";
import { wheelContacts, type WheelSpot } from "../lib/cruise/stance";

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
    roadFeedback: new RoadFeedback(),
    shadowDirty: new ShadowDirty(24),
    shadowInputs: new Float64Array(24),
    gpuTimer: null,
    programWatch: null,
    envWatch: null,
    watchFrame: 0,
    blurAllowed: false,
    carRoot: new Group(),
    headlights: "auto" as Headlights,
    beam: "low" as Beam,
    glare: 0,
    beamOrigin: null as Vector3 | null,
    snowCover: 0,
    pt: roadPoint(),
    seed: 1,

    s: 0,
    autoSteer: false,
    autopilotSetting: undefined as boolean | undefined,
    autopilotRunning: undefined as boolean | undefined,
    y: 0,
    vy: 0,
    airborne: false,
    glance: null as { yaw: number; t: number } | null,
    probe: {
      at: (x: number, z: number, out: Footing = footing()): Footing => Object.assign(out, footing(), { road: true, s: x, d: z }),
      cameraHeight: () => 0,
      reset() {},
    },
    fx: 0,
    fz: 0,
    yaw: 0,
    motion: { vy: 0, r: 0, delta: 0 } as Motion,
    pivot: new Vector3(),
    flames: { update() {}, burst() {}, dispose() {} },
    skids: { lay() {} },
    rubberAt: new Vector3(),
    lastD: NaN,
    cameraRoof: 1.8,
    bonnetEye: new Vector3(1, 1.4, 0),
    aheadBends: [] as { curvature: number; at: number }[],
    railPosition: [0, 0] as [number, number],
    impact: null as { share: number; strength: number } | null,
    progress: {
      reached: 0, boundary: 0, line: { x: 0, z: 0, ax: 1, az: 0 },
      advance: () => false, ahead: () => Infinity, isBehind: () => false, directionAt: (): [number, number] => [1, 0],
    },
    wrongWay: new WrongWay(),
    warning: null as RoadWarning,
    jolt: 0,
    rubberFwd: new Vector3(),
    puffFwd: new Vector3(),
    puffAt: new Vector3(),
    turned: new Vector3(),
    aids: null as Aids | null,
    chassis: plainChassis(),
    formula: false,
    slide: 0,
    spin: 0,
    tiltP: 0,
    tiltR: 0,
    wheelSpots: [] as WheelSpot[],
    contacts: wheelContacts(0),
    footing: null as Footing | null,
    underCar: footing(),
    lane: LANE_OFFSET,
    puffs: { emit() {}, update() {} },
    puffDue: 0,
    blocked: false,
    lastSteerAt: -10,
    camYaw: 0,
    accelSm: 0,
    prevV: 0,
    pitch: 0,
    pitchVel: 0,
    heave: spring(),
    bumpPitch: spring(),
    bumpRoll: spring(),
    roll: 0,
    distance: 0,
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
    weatherPace: 1,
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
    bloomOn: false,
    bloomAllowed: true,
    fovBase: 60,
    dpr: 1,
    size: { w: 1, h: 1 },
    camMode: "chase" as CameraMode,
    acousticSample: { overhead: Infinity, wall: Infinity, passing: Infinity },
    routeOut: { x: 0, z: 0, yaw: 0, pts: new Float32Array(0), count: 0, from: 0, s: 0 },
  };
}

/** The scene's private methods, for tests that call them directly. */
interface Methods {
  drive(drive: Drive, v: number, dt: number): void;
  place(dt: number, drive?: Drive): void;
  placeCamera(dt: number, mode: CameraMode, v: number, snap: boolean): void;
  grip(): number;
  ground(): { name: string; mu: number; loose: boolean };
  railCheck(nx: number, nz: number, wx: number, wz: number, v: number): [number, number] | null;
  laneAssist(input: number, v: number, dt: number): number;
  updateRoadFeedback(dt: number, speedKmh: number): void;
  followProgress(dt: number, v: number, direction: number): void;
  updateLights(drive: Drive): void;
  updateRain(rain: number, speed: number, heading: number): void;
  applyLook(look: Look, force: boolean): void;
}

type Neutral = ReturnType<typeof neutral> & Methods;
/** The scene's private side: neutral values and methods, with the test's own fields in place of theirs. */
export type SceneState<F> = Omit<Neutral, keyof F> & F;

/**
 * A cruise scene without its constructor (so without a graphics context): the real methods over
 * neutral fields, with the given ones put in place of them. `scene` is the public side of it and
 * `state` the same object with its private fields in reach.
 */
export function sceneStub<F extends object>(fields: F): { scene: CruiseScene; state: SceneState<F> } {
  const scene: CruiseScene = Object.create(CruiseScene.prototype);
  const land = () => (scene as unknown as { land: { hills(x: number, z: number): number; supportHeight(x: number, z: number): number } }).land;
  Object.assign(scene, neutral(), {
    feelHills: (x: number, z: number) => land().hills(x, z),
    feelSupport: (x: number, z: number) => land().supportHeight(x, z),
  }, fields);
  return { scene, state: scene as unknown as SceneState<F> };
}
