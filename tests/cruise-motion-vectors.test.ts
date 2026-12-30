import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { PostPipeline } from "../components/cruise/postPipeline";
import { DEFAULTS, graphicsOf, restoreSettings } from "../components/cruise/settings";
import { speedBlurOutputPass } from "../components/cruise/speedBlur";
import { VelocityPass } from "../components/cruise/velocityPass";
import { historyUsable, MOTION_PROFILES, motionSizes, sampleWeight, SHUTTER, shutterScale, WHEEL_SMEAR, wheelSweep } from "../lib/cruise/motionVectors";
import { stubRenderer } from "./stubRenderer";

const high = graphicsOf({ ...DEFAULTS, distance: "far" });
const ultra = graphicsOf({ ...DEFAULTS, distance: "extreme" });
const passesOf = (post: PostPipeline) => post.composer.passes;
const velocityOf = (post: PostPipeline) => passesOf(post).find((p) => p instanceof VelocityPass) as VelocityPass | undefined;
const uniformsOf = (post: PostPipeline) => (passesOf(post).at(-1) as unknown as ReturnType<typeof speedBlurOutputPass>).uniforms;

function build(depthResolves = true) {
  const stub = stubRenderer({ depthResolves });
  const camera = new THREE.PerspectiveCamera(60, 2, 0.1, 1000);
  const post = new PostPipeline(stub.asRenderer, new THREE.Scene(), camera);
  post.resize(800, 400, 1);
  return { ...stub, post, camera };
}

describe("the sums behind the blur", () => {
  it("gives a streak the same length at 30, 60 and 120 frames a second", () => {
    const speed = 600; // pixels a second
    for (const fps of [30, 60, 120]) expect((speed / fps) * shutterScale(1 / fps)).toBeCloseTo(speed * SHUTTER);
    expect(shutterScale(0)).toBe(0);
  });

  it("has no history over a pause, a long frame or a camera cut", () => {
    expect(historyUsable(1 / 30, 3, 0.05)).toBe(true);
    expect(historyUsable(0, 0, 0)).toBe(false);
    expect(historyUsable(0.25, 0, 0)).toBe(false);
    expect(historyUsable(1 / 60, 40, 0)).toBe(false);
    expect(historyUsable(1 / 60, 0, 1)).toBe(false);
  });

  it("never lets a fast wheel smear far or turn backwards", () => {
    expect(wheelSweep(0.1, 0.5)).toBe(0.1);
    for (const fps of [30, 60, 120]) {
      const s = shutterScale(1 / fps);
      const sweep = wheelSweep(400 / fps, s);
      expect(sweep).toBeGreaterThan(0);
      expect(sweep).toBeLessThan(Math.PI);
      expect(sweep * s).toBeLessThanOrEqual(WHEEL_SMEAR + 1e-9);
      expect(wheelSweep(-400 / fps, s)).toBe(-sweep);
    }
    expect(wheelSweep(NaN, 1)).toBe(0);
  });

  it("keeps a still car sharp over a moving road, and lets a moving one cover it", () => {
    // a still pixel on the car, with road farther off streaking past
    expect(sampleWeight(4, 0, 6, 12, 20)).toBe(0);
    // road next to the still car takes nothing from it
    expect(sampleWeight(4, 12, 20, 0, 6)).toBe(0);
    // a nearer thing moving far enough does reach across
    expect(sampleWeight(4, 0, 20, 12, 6)).toBeGreaterThan(0);
    expect(sampleWeight(4, 12, 20, 12, 20)).toBeGreaterThan(0);
  });

  it("sizes the velocity buffer and its sixteen-pixel tiles by preset", () => {
    expect(motionSizes(1920, 1080, MOTION_PROFILES.high)).toEqual({ width: 960, height: 540, texels: 8, columns: 120, rows: 68 });
    expect(motionSizes(1920, 1080, MOTION_PROFILES.ultra)).toEqual({ width: 1920, height: 1080, texels: 16, columns: 120, rows: 68 });
    expect(MOTION_PROFILES.high).toMatchObject({ samples: 5, cap: 10 });
    expect(MOTION_PROFILES.ultra).toMatchObject({ samples: 9, cap: 18 });
  });
});

describe("the saved setting", () => {
  it("keeps the blur off for those who had turned the shake off, and is separate from then on", () => {
    expect(restoreSettings({}).motionBlur).toBe("auto");
    expect(restoreSettings({ shake: false }).motionBlur).toBe("off");
    expect(restoreSettings({ shake: false, motionBlur: "auto" }).motionBlur).toBe("auto");
    expect(restoreSettings({ motionBlur: 3 }).motionBlur).toBe("auto");
    expect(graphicsOf({ ...DEFAULTS, distance: "far", shake: false }).motionBlur).toBe(true);
    expect(graphicsOf({ ...DEFAULTS, distance: "far", motionBlur: "off" }).motionBlur).toBe(false);
    expect(graphicsOf(DEFAULTS).motionBlur).toBe(false);
  });
});

describe("velocity buffers in the pipeline", () => {
  it("exist only while the blur is on, and are released when it goes off", () => {
    const { post } = build();
    expect(velocityOf(post)).toBeUndefined();
    post.configure(high);
    const pass = velocityOf(post)!;
    expect([pass.velocity.width, pass.velocity.height, uniformsOf(post).uSamples.value]).toEqual([400, 200, 5]);
    expect(passesOf(post).indexOf(pass)).toBeLessThan(passesOf(post).indexOf(post.bloom));
    post.configure(ultra);
    expect(velocityOf(post)).toBe(pass);
    expect([pass.velocity.width, uniformsOf(post).uSamples.value]).toEqual([800, 9]);
    let freed = 0;
    pass.velocity.addEventListener("dispose", () => freed++);
    post.configure({ ...ultra, motionBlur: false });
    expect([velocityOf(post), freed, uniformsOf(post).tVelocity.value]).toEqual([undefined, 1, null]);
  });

  it("falls back to the radial blur where depth cannot be resolved", () => {
    const { post } = build(false);
    post.configure(high);
    expect(velocityOf(post)).toBeUndefined();
    post.render(1 / 60, 0.003);
    expect(uniformsOf(post).amount.value).toBe(0.003);
    expect(uniformsOf(post).uMotion.value).toBe(0);
  });

  it("blurs only from the second frame, and not after a cut, a pause or a resize", () => {
    const { post } = build();
    post.configure(high);
    const moving = (dt = 1 / 60) => {
      post.render(dt, 0.003);
      expect(uniformsOf(post).amount.value).toBe(0);
      return uniformsOf(post).uMotion.value;
    };
    expect([moving(), moving()]).toEqual([0, 1]);
    post.cut();
    expect([moving(), moving()]).toEqual([0, 1]);
    expect([moving(0), moving(), moving()]).toEqual([0, 0, 1]);
    post.resize(640, 320, 1);
    expect([moving(), moving()]).toEqual([0, 1]);
  });

  it("follows the car's own parts, with glass left out", () => {
    const { post, renderer, camera } = build();
    const root = new THREE.Group();
    const node = new THREE.Group();
    const rotor = new THREE.Group();
    const geometry = new THREE.BoxGeometry();
    const body = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
    const tyre = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial());
    const glass = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ transparent: true }));
    rotor.add(tyre);
    node.add(rotor);
    root.add(body, glass, node);
    post.setMovers(root, [{ node, rotor }]);
    post.configure(high);
    camera.position.set(0, 1, 6);
    const seen: THREE.Matrix4[] = [];
    let drawn = 0;
    renderer.render.mockImplementation(((scene: THREE.Object3D) => {
      if (!(scene instanceof THREE.Scene) || !scene.children.length) return;
      drawn = scene.children.length;
      seen.length = 0;
      for (const proxy of scene.children as THREE.Mesh[]) {
        proxy.onBeforeRender(null!, null!, null!, null!, null!, null!);
        seen.push(((proxy.material as THREE.ShaderMaterial).uniforms.uPrevious.value as THREE.Matrix4).clone());
      }
    }) as never);
    const frame = () => {
      root.updateMatrixWorld(true);
      post.render(1 / 60, 0);
    };
    frame();
    body.position.x = 1;
    rotor.userData.turned = 0.2;
    rotor.rotation.z = -0.2;
    frame();
    expect(drawn).toBe(2);
    const current = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    // both were at the origin, unturned, the frame before: each is taken back to there
    for (const before of seen) before.elements.forEach((v, i) => expect(v).toBeCloseTo(current.elements[i], 5));
  });
});

it("streaks in linear light, ahead of the mist, scattering, tone map and grade", () => {
  const shader = speedBlurOutputPass().material.fragmentShader;
  const at = (text: string) => shader.indexOf(text);
  expect(at("color.rgb = streaked(color.rgb)")).toBeGreaterThan(0);
  expect(at("color.rgb = streaked(color.rgb)")).toBeLessThan(at("color.rgb = misted(color.rgb)"));
  expect(at("color.rgb += scattered()")).toBeLessThan(at("applyGrade(gl_FragColor.rgb)"));
});
