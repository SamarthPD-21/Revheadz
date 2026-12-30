import { PostPipeline } from "../components/cruise/postPipeline";
import { stubRenderer } from "./stubRenderer";
import { describe, expect, it, vi } from "vitest";
import { PerspectiveCamera, Scene } from "three";
import { CruiseScene } from "../components/cruise/scene";
import { DEFAULTS, graphicsOf, PRESETS } from "../components/cruise/settings";
import { crossedJoint, JOINT_SPACING, roadRoarGain, roadRoarHz, roadSurfaceAt, RoadFeedback, rumbleContact, speedBlurAmount, windBuffet } from "../lib/cruise/roadFeel";

describe("road connection", () => {
  it("keeps surfaces deterministic and gives bridge decks priority", () => {
    expect(roadSurfaceAt(0, false, 4.2)).toBe("fresh");
    expect(roadSurfaceAt(500, false, 4.2)).toBe("aged");
    expect(roadSurfaceAt(1500, false, 7.8)).toBe("concrete");
    expect(roadSurfaceAt(1500, true, 7.8)).toBe("bridge");
    expect(roadSurfaceAt(1500, false, 4.2)).toBe("aged");
  });

  it("builds bounded, distinct road roar and is silent at rest in both directions", () => {
    const tones = new Set<number>();
    for (const surface of ["fresh", "aged", "bridge", "concrete"] as const) {
      expect(roadRoarGain(surface, 0)).toBe(0);
      expect(roadRoarGain(surface, 100)).toBe(roadRoarGain(surface, -100));
      tones.add(roadRoarHz(surface, 100));
      for (let speed = 0; speed < 400; speed += 5) {
        expect(roadRoarGain(surface, speed + 5)).toBeGreaterThanOrEqual(roadRoarGain(surface, speed));
        expect(roadRoarGain(surface, speed)).toBeLessThan(0.5);
        expect(roadRoarHz(surface, speed)).toBeLessThanOrEqual(390);
      }
    }
    expect(tones.size).toBe(4);
    expect(roadRoarGain("fresh", 120)).toBeLessThan(roadRoarGain("aged", 120));
  });

  it("detects narrow joints even when a frame steps over them, in either direction", () => {
    expect(crossedJoint(23, 25, true)).toBe(true);
    expect(crossedJoint(25, 23, true)).toBe(true);
    expect(crossedJoint(23, 25, false)).toBe(false);
    expect(crossedJoint(25, 26, true)).toBe(false);
    expect(crossedJoint(NaN, 25, true)).toBe(false);
    expect(crossedJoint(0, JOINT_SPACING * 10, true)).toBe(false);
  });

  it("only vibrates at the outer edge of tight bends and accounts for tyre width", () => {
    expect(rumbleContact(1 / 80, 0, 4.2, 1.8)).toBe(0);
    expect(rumbleContact(1 / 80, 3.4, 4.2, 1.8)).toBe(0);
    expect(rumbleContact(1 / 80, -3.4, 4.2, 1.8)).toBeGreaterThan(0.8);
    expect(rumbleContact(-1 / 80, 3.4, 4.2, 1.8)).toBeGreaterThan(0.8);
    expect(rumbleContact(-1 / 500, 3.4, 4.2, 1.8)).toBe(0);
    expect(rumbleContact(-1 / 80, 6, 4.2, 1.8)).toBe(0);
    expect(rumbleContact(-1 / 80, 6.8, 7.8, 2)).toBeGreaterThan(0);
  });

  it("gives a small decaying bump, suppresses contact in the air and at rest, and resets the pulse each step", () => {
    const feel = new RoadFeedback();
    const step = (s: number, onRoad = true, speed = 100) => feel.step(s, true, 4.2, 1 / 80, -3.4, 1.8, speed, onRoad, 1 / 60);
    step(23);
    expect(feel.joint).toBe(0);
    step(25);
    expect(feel.joint).toBe(1);
    expect(feel.bump).toBe(0.008);
    step(26);
    expect(feel.joint).toBe(0);
    expect(feel.bump).toBeLessThan(0.008);
    expect(feel.rumble).toBeGreaterThan(0);
    step(49, false);
    expect(feel.joint).toBe(0);
    expect(feel.rumble).toBe(0);
    step(49, true, 0);
    expect(feel.rumble).toBe(0);
    for (let i = 0; i < 60; i++) step(49);
    expect(feel.bump).toBeLessThan(1e-8);
  });
});

describe("comfortable speed cues", () => {
  it("bypasses blur on Low and Medium and starts smoothly above 200 on High and Ultra", () => {
    for (const preset of PRESETS) {
      const graphics = graphicsOf({ ...DEFAULTS, ...preset.q });
      expect(speedBlurAmount(300, graphics.motionBlur ?? false) > 0).toBe(preset.id === "high" || preset.id === "ultra");
    }
    expect(speedBlurAmount(200, true)).toBe(0);
    expect(speedBlurAmount(201, true)).toBeLessThan(0.00001);
    expect(speedBlurAmount(300, false)).toBe(0);
    expect(speedBlurAmount(-320, true)).toBe(0.0035);
    expect(speedBlurAmount(1000, true)).toBe(0.0035);
  });

  it("keeps buffeting small, continuous, speed dependent and independent of travel direction", () => {
    for (let time = 0; time < 10; time += 1 / 120) {
      expect(windBuffet(0, time)).toBeCloseTo(0, 12);
      expect(Math.abs(windBuffet(400, time))).toBeLessThanOrEqual(0.00065);
      expect(windBuffet(200, time)).toBe(windBuffet(-200, time));
      expect(Math.abs(windBuffet(400, time + 1 / 60) - windBuffet(400, time))).toBeLessThan(0.00012);
    }
  });
});

it("keeps the scene multisampled at every setting and leaves speed blur to High and Ultra", () => {
  const { asRenderer, renderer } = stubRenderer();
  const post = new PostPipeline(asRenderer, new Scene(), new PerspectiveCamera());
  const composed = vi.spyOn(post.composer, "render").mockImplementation(() => {});
  post.resize(64, 64, 1);
  const scene = Object.create(CruiseScene.prototype);
  Object.assign(scene, {
    resolution: { configure: vi.fn(), scale: 1 }, quality: 1,
    world: { setRange: vi.fn(), setSurfaceDetail: vi.fn(), setShadowFilter: vi.fn() }, atmo: { setQuality: vi.fn(), setGlare: vi.fn() }, smoke: { setTier: vi.fn() }, post,
  });
  const high = graphicsOf({ ...DEFAULTS, distance: "far" });
  for (const [graphics, blurred] of [[high, true], [graphicsOf(DEFAULTS), false], [{ ...high, motionBlur: undefined }, false], [{ ...high, shake: false }, true], [graphicsOf({ ...DEFAULTS, distance: "far", motionBlur: "off" }), false]] as const) {
    scene.setGraphics(graphics);
    composed.mockClear();
    renderer.render.mockClear();
    post.bloom.strength = 0;
    post.render(1 / 60, 0.003);
    expect([composed.mock.calls.length, renderer.render.mock.calls.length]).toEqual(blurred ? [1, 0] : [0, 1]);
    expect([post.composer.renderTarget1.samples, post.composer.renderTarget2.samples]).toEqual([0, 4]);
  }
  post.dispose();
});
