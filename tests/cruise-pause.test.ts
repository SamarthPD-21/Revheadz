import { FrameTimings } from "../components/cruise/frameTimings";
import { CameraFade } from "../components/cruise/cameraFade";
import { describe, expect, it, vi } from "vitest";
import { Color, DirectionalLight, Group, OrthographicCamera, PerspectiveCamera, Scene } from "three";
import type { CruiseScene, Drive, Look } from "../components/cruise/scene";
import { ShadowDirty } from "../lib/cruise/shadowDirty";
import { Simulation } from "../lib/sim/Simulation";
import { vehicles } from "../lib/vehicles";
import { sceneStub } from "./sceneStub";

const drive: Drive = { speedKmh: 72, reverse: false, throttle: 0.5, brake: 0, wheelspin: 0, locked: false, handbrake: false, steer: 0, ignition: true };
const look: Look = { hour: 12.5, weather: "changing", camera: "chase", season: "summer", seasonCycle: true };

/** A driving frame, as the cruise screen runs one. */
function driveOn(scene: CruiseScene, dt: number, now: Look) {
  const stepDt = scene.beginFrame(dt, now);
  scene.stepCar(stepDt, drive);
  scene.draw(stepDt, drive, now);
}

function fixture() {
  const sun = new DirectionalLight(new Color(1, 1, 1));
  sun.position.set(100, 100, 0);
  const camera = new PerspectiveCamera(58, 2, 0.1, 1000);
  camera.position.set(12, 4, -6);
  camera.lookAt(0, 1, 0);
  const state = {
    timings: new FrameTimings(),
    camera, cameraHeight: () => 0, scene: new Scene(), carRoot: new Group(), car: { length: 4.5 },
    time: 14, lookTime: 14, previewHour: false, distance: 100, s: 40, yaw: 0.3, pauseActive: false, resumeFrame: false,
    pauseMotion: false, pauseAngle: 0, pauseCamera: null, seed: 42,
    orbit: { yaw: 0.1, pitch: 0.2, at: 10 },
    fovBase: 58,
    season: "summer", seasonStart: "summer", seasonAt: 0, seasonCycle: true,
    shownHour: 12.5, requestedHour: 12.5, hourFrom: 12.5, hourAt: 0, lastHour: NaN,
    world: { cameraFade: new CameraFade(), setSeason: vi.fn(), setLight: vi.fn(), setSnow: vi.fn(), setFoliageLighting: vi.fn(), update: vi.fn(), animate: vi.fn(), shadowEpoch: 0, setShadowCasterDistance: vi.fn(), setShadowFilter: vi.fn() },
    shadowDirty: new ShadowDirty(40), shadowInputs: new Float64Array(40),
    atmo: { shadowInputs: () => 0, set: vi.fn(), follow: vi.fn(), hemi: { color: new Color(), groundColor: new Color() }, light: { night: 0, wet: 0, elevation: 1 }, sun },
    sunView: new OrthographicCamera(),
    reflections: { setLight: vi.fn() }, renderer: { shadowMap: { needsUpdate: false }, render: vi.fn(), getPixelRatio: () => 1 },
    post: { bloom: { strength: 0 }, render: vi.fn() }, size: { w: 844, h: 390 },
    prevV: 20, accelSm: 0, pitch: 0, pitchVel: 0,
    drive: vi.fn(), pose: vi.fn(), updateLights: vi.fn(), updateNightAtmosphere: vi.fn(), placeCamera: vi.fn(), updateRain: vi.fn(),
    kickUp: vi.fn(), smokeUp: vi.fn(), layRubber: vi.fn(), flames: { update: vi.fn() }, puffs: { update: vi.fn(), cull: vi.fn() },
  };
  const { scene } = sceneStub(state);
  return { scene, state: scene as unknown as typeof state };
}

describe("cruise pause", () => {
  it("freezes driving, distance, day, seasons and weather while rendering the showroom", () => {
    const { scene, state } = fixture();
    driveOn(scene, 0, look);
    const weather = { ...scene.weather };
    const before = { time: state.time, hour: state.shownHour, distance: scene.trip };
    state.drive.mockClear();
    state.world.animate.mockClear();
    scene.setPaused(true);
    for (let i = 0; i < 600; i++) {
      expect(scene.simulationDelta(1)).toBe(0);
      scene.drawPaused(1, drive, look);
    }
    expect(scene.paused).toBe(true);
    expect(scene.trip).toBe(before.distance);
    expect(state.time).toBe(before.time);
    expect(state.shownHour).toBe(before.hour);
    expect(scene.weather).toEqual(weather);
    expect(state.drive).not.toHaveBeenCalled();
    expect(state.world.animate).not.toHaveBeenCalled();
    expect(state.world.update).toHaveBeenCalled();
    expect(state.post.render).toHaveBeenCalledTimes(601);
    scene.setPaused(false);
    driveOn(scene, 10, look);
    expect(scene.trip - before.distance).toBeCloseTo(20 / 60);
    expect(state.drive.mock.calls[0][1]).toBeCloseTo(1 / 60);
  });


  it("previews a chosen hour while keeping the simulation and weather clock frozen", () => {
    const { scene, state } = fixture();
    driveOn(scene, 0, look);
    scene.setPaused(true);
    const night = { ...look, hour: 23 };
    for (let i = 0; i < 30; i++) scene.drawPaused(0.1, drive, night);
    expect(state.shownHour).toBe(23);
    expect(state.time).toBe(14);
    expect(scene.trip).toBe(100);
    scene.setPaused(false);
    driveOn(scene, 1 / 60, night);
    expect(state.shownHour).toBe(23);
  });

  it("preserves engine physics and clamps the first shared step after a long pause", () => {
    const { scene } = fixture();
    const sim = new Simulation(vehicles[0], () => 0.5);
    sim.toggleIgnition();
    for (let i = 0; i < 120; i++) sim.advance(1 / 60);
    const before = { ...sim.state };
    let hour = 12.5;
    scene.setPaused(true);
    for (let i = 0; i < 100; i++) {
      const dt = scene.simulationDelta(10);
      if (!scene.paused) sim.advance(dt);
      hour += dt / 60;
    }
    expect(sim.state).toEqual(before);
    expect(hour).toBe(12.5);
    scene.setPaused(false);
    scene.setPaused(false);
    const dt = scene.simulationDelta(60);
    expect(dt).toBeCloseTo(1 / 60);
    sim.advance(dt);
    driveOn(scene, dt, look);
    expect(scene.trip).toBeCloseTo(100 + 20 / 60);
    expect(scene.simulationDelta(60)).toBe(0.1);
  });

  it("orbits independently and restores the exact driving camera without changing its mode", () => {
    const { scene, state } = fixture();
    const position = state.camera.position.clone();
    const rotation = state.camera.quaternion.clone();
    scene.setPaused(true);
    const orbit = { ...state.orbit };
    scene.nudgeOrbit(100, 50);
    expect(state.orbit).toEqual(orbit);
    scene.drawPaused(0.1, drive, look);
    const showroom = state.camera.position.clone();
    scene.setPaused(true);
    scene.drawPaused(0.1, drive, look);
    expect(state.camera.position.equals(showroom)).toBe(false);
    scene.setPaused(false);
    expect(state.camera.position.equals(position)).toBe(true);
    expect(state.camera.quaternion.equals(rotation)).toBe(true);
    expect(state.camera.fov).toBe(58);
    expect(state.placeCamera).not.toHaveBeenCalled();
  });

  it("redraws a still car's shadow only when its level of detail changes what casts", () => {
    const { scene, state } = fixture();
    const cover = { level: 0, detail: 1, full: 1 };
    Object.assign(state, { carLod: { cover, update: vi.fn() }, carDetail: {} });
    const { shadowMap } = state.renderer;
    const redrawn = () => {
      shadowMap.needsUpdate = false;
      scene.drawPaused(0.1, drive, look);
      return shadowMap.needsUpdate;
    };
    scene.setPaused(true, true);
    redrawn();
    expect(redrawn()).toBe(false);
    cover.detail = 0;
    expect(redrawn()).toBe(true);
    cover.full = 0.5;
    expect(redrawn()).toBe(false);
    cover.full = 0;
    expect(redrawn()).toBe(true);
  });

  it("keeps the showroom still for reduced motion, including preference changes while paused", () => {
    const { scene, state } = fixture();
    scene.setPaused(true, true);
    scene.drawPaused(0.1, drive, look);
    const position = state.camera.position.clone();
    scene.drawPaused(10, drive, look);
    expect(state.camera.position.equals(position)).toBe(true);
    scene.setPaused(true, false);
    scene.drawPaused(0.1, drive, look);
    expect(state.camera.position.equals(position)).toBe(false);
    scene.setPaused(true, true);
    const stopped = state.camera.position.clone();
    scene.drawPaused(0.1, drive, look);
    expect(state.camera.position.equals(stopped)).toBe(true);
  });
});
