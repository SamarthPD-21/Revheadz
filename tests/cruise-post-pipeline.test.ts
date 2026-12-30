import { createGrade } from "../lib/cruise/colorGrade";
import * as THREE from "three";
import { ShaderPass } from "three/examples/jsm/postprocessing/ShaderPass.js";
import { CopyShader } from "three/examples/jsm/shaders/CopyShader.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BLOOM_SIGNAL } from "../components/cruise/emissiveBloom";
import { lampHaze, roadGlow } from "../components/cruise/nightRoad";
import { PostPipeline, selectPipeline } from "../components/cruise/postPipeline";
import { DEFAULTS, PRESETS, graphicsOf } from "../components/cruise/settings";
import { stubRenderer } from "./stubRenderer";

function build(options?: Parameters<typeof stubRenderer>[0]) {
  const stub = stubRenderer(options);
  const post = new PostPipeline(stub.asRenderer, new THREE.Scene(), new THREE.PerspectiveCamera());
  const composed = vi.spyOn(post.composer, "render");
  post.resize(800, 400, 1);
  /** Which way one frame went. */
  const path = (blur = 0) => {
    composed.mockClear();
    stub.renderer.render.mockClear();
    post.render(1 / 60, blur);
    expect(composed.mock.calls.length).toBeLessThanOrEqual(1);
    if (!composed.mock.calls.length) expect(stub.renderer.render).toHaveBeenCalledOnce();
    return composed.mock.calls.length ? "composer" : "direct";
  };
  return { ...stub, post, composed, path };
}

const bloomTargets = (post: PostPipeline) => [...post.bloom.targets];

afterEach(() => vi.restoreAllMocks());

describe("pipeline selection", () => {
  const open = { samples: 4, width: 800, height: 400, glow: false, blur: 0, scattering: false };

  it("uses the composer only when an effect needs it", () => {
    expect(selectPipeline(open)).toBe("direct");
    expect(selectPipeline({ ...open, glow: true })).toBe("composer");
    expect(selectPipeline({ ...open, blur: 0.001 })).toBe("composer");
    expect(selectPipeline({ ...open, scattering: true })).toBe("composer");
  });

  it("never draws through a single-sampled or empty scene target", () => {
    const all = { ...open, glow: true, blur: 0.003, scattering: true };
    expect(selectPipeline({ ...all, samples: 0 })).toBe("direct");
    expect(selectPipeline({ ...all, width: 0 })).toBe("direct");
    expect(selectPipeline({ ...all, height: 0 })).toBe("direct");
  });
});

describe("post pipeline", () => {
  it("shares the selected operator across direct and composed draws", () => {
    const { post, asRenderer, path } = build();
    post.bloom.strength = 0.3;
    for (const toneMapping of ["aces", "neutral"] as const) {
      for (const bloom of [true, false]) {
        post.configure({ bloom, toneMapping });
        expect(path()).toBe(bloom ? "composer" : "direct");
        expect(asRenderer.toneMapping).toBe(toneMapping === "aces" ? THREE.ACESFilmicToneMapping : THREE.NeutralToneMapping);
      }
    }
    post.dispose();
  });

  it("keeps the fused grade active when glow and motion blur are switched off", () => {
    const { post, path } = build();
    post.grade = createGrade();
    post.bloom.strength = 0.3;
    for (const bloom of [true, false]) {
      post.configure({ bloom, colorGrade: "fused", motionBlur: bloom });
      expect(path()).toBe("composer");
      const output = post.composer.passes.at(-1) as ShaderPass;
      expect(output.uniforms.uGrade.value.z).toBe(1);
    }
    post.dispose();
  });

  it("stores the scene as multisampled linear half float with depth and no stencil", () => {
    const { post } = build();
    const { renderTarget1: ping, renderTarget2: scene } = post.composer;
    expect(scene.texture.type).toBe(THREE.HalfFloatType);
    expect(scene.texture.format).toBe(THREE.RGBAFormat);
    expect(scene.texture.colorSpace).toBe(THREE.LinearSRGBColorSpace);
    expect([scene.samples, scene.depthBuffer, scene.stencilBuffer, scene.resolveDepthBuffer]).toEqual([4, true, false, false]);
    expect([ping, ...bloomTargets(post)].every((t) => !t.depthBuffer && t.samples === 0)).toBe(true);
  });

  it("keeps the same samples whatever blur, shake and glow are set to", () => {
    const { post } = build();
    for (const bloom of [true, false]) for (const motionBlur of [true, false, undefined]) for (const shake of [true, false, undefined]) {
      post.configure({ bloom, motionBlur, shake });
      expect([post.composer.renderTarget1.samples, post.composer.renderTarget2.samples]).toEqual([0, 4]);
    }
  });

  it("reports the samples and passes the last frame really drew", () => {
    const { post, gl, path } = build();
    Object.assign(gl, { getParameter: () => 2 });
    post.configure({ bloom: true, motionBlur: true });
    post.bloom.strength = 0;
    path();
    expect(post.lastFrame()).toEqual({ msaaSamples: 2, effects: { composer: false, bloom: false, motionBlur: false, scattering: false } });
    post.bloom.strength = 0.3;
    path(0.002);
    expect(post.lastFrame()).toEqual({ msaaSamples: 4, effects: { composer: true, bloom: true, motionBlur: true, scattering: false } });
  });

  it("takes the most samples the hardware offers, up to four", () => {
    expect(build({ counts: [2] }).post.composer.renderTarget2.samples).toBe(2);
    expect(build({ counts: [16, 8, 4, 2] }).post.samples).toBe(4);
  });

  it.each([{ counts: [] }, { floatTargets: false }])("stays on the antialiased canvas where the scene cannot be multisampled (%o)", (options) => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { post, path } = build(options);
    post.configure({ bloom: true, motionBlur: true });
    post.bloom.strength = 0.4;
    expect(post.samples).toBe(0);
    expect(path(0.003)).toBe("direct");
    expect(console.warn).toHaveBeenCalledOnce();
  });

  it.each(PRESETS)("draws $id directly by day and through the composer only for its own effects", ({ q }) => {
    const { post, path } = build();
    const graphics = graphicsOf({ ...DEFAULTS, ...q });
    post.configure(graphics);
    post.bloom.strength = 0;
    expect(path()).toBe("direct");
    post.bloom.strength = 0.4;
    expect(path()).toBe(graphics.bloom ? "composer" : "direct");
    post.bloom.strength = 0;
    expect(path(0.003)).toBe(graphics.motionBlur ? "composer" : "direct");
    // camera shake no longer has any say over the blur
    post.configure({ ...graphics, shake: false });
    expect(path(0.003)).toBe(graphics.motionBlur ? "composer" : "direct");
    post.configure({ ...graphics, motionBlur: false });
    expect(path(0.003)).toBe("direct");
  });

  it("redraws a paused frame once, with glow and without blur", () => {
    const { post, composed } = build();
    post.configure({ bloom: true, motionBlur: true });
    post.bloom.strength = 0.4;
    post.render(1 / 60, 0.003);
    post.render(0, 0);
    expect(composed).toHaveBeenCalledTimes(2);
    expect((post.composer.passes.at(-1) as unknown as { uniforms: { amount: { value: number } } }).uniforms.amount.value).toBe(0);
  });

  it("starts in the scene target whichever way the buffers were left", () => {
    const { post, composed } = build();
    post.bloom.strength = 0.4;
    post.composer.swapBuffers();
    composed.mockImplementation(() => expect(post.composer.readBuffer).toBe(post.composer.renderTarget2));
    post.render(0, 0);
    expect(composed).toHaveBeenCalledOnce();
  });

  it("sizes every target from the drawing buffer and only when it changes", () => {
    const { post, renderer } = build();
    post.resize(801, 401, 1.25);
    const { renderTarget1: ping, renderTarget2: scene } = post.composer;
    expect([scene.width, scene.height, ping.width, ping.height]).toEqual([1001, 501, 1001, 501]);
    expect([post.bloom.targets[0].width, post.bloom.targets[0].height]).toEqual([501, 251]);
    renderer.setSize.mockClear();
    renderer.setPixelRatio.mockClear();
    const resized = vi.spyOn(post.composer, "setSize");
    const freed = vi.fn();
    for (const t of [ping, scene, ...bloomTargets(post)]) t.addEventListener("dispose", freed);
    for (let i = 0; i < 20; i++) post.resize(801, 401, 1.25);
    expect(renderer.setSize).not.toHaveBeenCalled();
    expect(renderer.setPixelRatio).not.toHaveBeenCalled();
    expect(resized).not.toHaveBeenCalled();
    expect(freed).not.toHaveBeenCalled();
    for (let i = 0; i < 5; i++) { post.resize(400, 200, 1); post.resize(801, 401, 1.25); }
    expect(post.composer.renderTarget2).toBe(scene);
    expect(scene.samples).toBe(4);
  });

  it.each([
    ["glow", true, 0], ["speed blur", false, 0.003], ["glow and speed blur", true, 0.003],
  ] as const)("draws only the scene into the multisampled target with %s", (_, glow, blur) => {
    const { post, draws } = build();
    post.configure({ bloom: glow, motionBlur: true });
    post.bloom.strength = 0.4;
    for (let frame = 0; frame < 3; frame++) {
      draws.length = 0;
      post.render(1 / 60, blur);
      expect(draws.filter((t) => t && t.samples > 0)).toEqual([post.composer.renderTarget2]);
      expect(draws[0]).toBe(post.composer.renderTarget2);
      expect(draws.filter((t) => t === null)).toHaveLength(1);
      expect(draws.at(-1)).toBeNull();
      // one extraction and two levels down and up; no copy back over the scene
      expect(draws).toHaveLength(glow ? 7 : 2);
    }
  });

  it("adds the glow in the output pass, and only while there is glow", () => {
    const { post } = build();
    const output = post.composer.passes.at(-1) as unknown as { uniforms: { glow: { value: number }; tBloom: { value: unknown } } };
    post.configure({ bloom: true, motionBlur: true });
    post.bloom.strength = 0.4;
    post.render(0, 0);
    expect(output.uniforms.glow.value).toBeCloseTo(0.4 * post.bloom.gain * 4);
    expect(output.uniforms.tBloom.value).toBe(post.bloom.texture);
    post.bloom.strength = 0;
    post.render(0, 0.003);
    expect(output.uniforms.glow.value).toBe(0);
  });

  it("marks glow sources only while the scene of a glowing frame is drawn", () => {
    const { post, composed } = build();
    post.configure({ bloom: true, motionBlur: true });
    const seen: number[] = [];
    composed.mockImplementation(() => { seen.push(BLOOM_SIGNAL.value); });
    post.bloom.strength = 0.4;
    post.render(0, 0);
    post.bloom.strength = 0;
    post.render(0, 0.003);
    expect(seen).toEqual([1, 0]);
    expect(BLOOM_SIGNAL.value).toBe(0);
  });

  it("keeps several scattering passes out of the multisampled target", () => {
    const { post, draws } = build();
    const passes = [new ShaderPass(CopyShader), new ShaderPass(CopyShader), new ShaderPass(CopyShader)];
    for (const pass of passes) post.addScattering(pass);
    post.bloom.strength = 0.4;
    for (const off of [-1, 0, 1, 2]) {
      passes.forEach((pass, i) => (pass.enabled = i !== off));
      draws.length = 0;
      post.render(0, 0);
      expect(draws.filter((t) => t && t.samples > 0)).toEqual([post.composer.renderTarget2]);
    }
    post.resize(400, 200, 1);
    draws.length = 0;
    passes.forEach((pass) => (pass.enabled = true));
    post.render(0, 0);
    expect(draws.filter((t) => t && t.width === 800)).toEqual([]);
  });

  it("chooses its path by the drawing buffer, not the size on the page", () => {
    const { post, path } = build();
    post.bloom.strength = 0.4;
    post.resize(1, 400, 0.75);
    expect(path()).toBe("direct");
    post.resize(800, 400, 0.75);
    expect(path()).toBe("composer");
  });

  it("neither allocates nor draws the scene target while no effect is allowed", async () => {
    const { post, renderer, composed, draws } = build();
    post.configure({ bloom: false });
    const prepare = vi.fn();
    await post.warm(true, prepare);
    expect(renderer.setRenderTarget).not.toHaveBeenCalled();
    expect(renderer.compileAsync).toHaveBeenCalledOnce();
    expect(prepare).toHaveBeenCalledOnce();
    expect(composed).not.toHaveBeenCalled();
    expect(draws).toEqual([null]);
  });

  it("draws directly until the scene target's programs are ready when an effect is switched on later", async () => {
    const { post, renderer, path } = build();
    post.configure({ bloom: false });
    await post.warm(true, () => {});
    const ready: (() => void)[] = [];
    const compiled: unknown[] = [];
    renderer.compileAsync.mockImplementation(() => {
      compiled.push(renderer.getRenderTarget());
      return new Promise<void>((resolve) => { ready.push(resolve); });
    });
    post.configure({ bloom: true });
    post.configure({ bloom: true });
    post.bloom.strength = 0.4;
    // the scene, the glow chain and the output, once each
    expect(compiled).toEqual([post.composer.renderTarget2, post.bloom.targets[0], null]);
    // frames drawn meanwhile still go to the canvas
    expect(renderer.getRenderTarget()).toBeNull();
    expect(path()).toBe("direct");
    for (const resolve of ready) resolve();
    await new Promise((resolve) => setTimeout(resolve));
    expect(path()).toBe("composer");
  });

  it("compiles every newly enabled shader, in every scene variant, when an effect is switched on later", async () => {
    const { post, renderer } = build();
    post.configure({ bloom: false });
    await post.warm(true, () => {});
    let variant = "";
    post.variants = (compile) => {
      for (variant of ["beam", "dark"]) compile();
      variant = "";
    };
    const scenes: unknown[] = [];
    const materials = new Map<THREE.Material, unknown>();
    let defines: object = {};
    renderer.compileAsync.mockImplementation((async (object: THREE.Object3D) => {
      if (object instanceof THREE.Scene) scenes.push([variant, renderer.getRenderTarget()]);
      else object.traverse((child) => {
        if (!(child instanceof THREE.Mesh)) return;
        const material = child.material as THREE.ShaderMaterial;
        materials.set(material, renderer.getRenderTarget());
        if (material.name === "OutputShader") defines = { ...material.defines };
      });
    }) as () => Promise<void>);
    post.configure({ bloom: true });
    const scene = post.composer.renderTarget2;
    expect(scenes).toEqual([["beam", scene], ["dark", scene]]);
    const output = (post.composer.passes.at(-1) as ShaderPass).material;
    const glow = post.bloom.materials;
    for (const material of glow) expect(materials.get(material)).toBe(post.bloom.targets[0]);
    expect(materials.get(output)).toBeNull();
    expect(materials.size).toBe(glow.length + 1);
    expect(renderer.getRenderTarget()).toBeNull();
    // compiled as it will be drawn, so the first composed frame builds nothing new
    expect(Object.keys(defines)).toEqual(["SRGB_TRANSFER", "NEUTRAL_TONE_MAPPING"]);
    const version = output.version;
    await new Promise((resolve) => setTimeout(resolve));
    post.bloom.strength = 0.4;
    post.render(0, 0);
    expect(output.version).toBe(version);
    expect(output.defines).toEqual(defines);
  });

  it("waits for every program to link, not only the ones last asked about", async () => {
    const { post, renderer, path } = build();
    post.configure({ bloom: false });
    await post.warm(true, () => {});
    let linked = false;
    renderer.info.programs.push({ isReady: () => linked });
    post.configure({ bloom: true });
    post.bloom.strength = 0.4;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(path()).toBe("direct");
    linked = true;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(path()).toBe("composer");
  });

  it("keeps its targets and draws directly while the window has no size", () => {
    const { post, path } = build();
    post.bloom.strength = 0.4;
    post.resize(0, 0, 1);
    expect([post.composer.renderTarget2.width, post.composer.renderTarget2.height]).toEqual([800, 400]);
    expect(path()).toBe("direct");
    post.resize(800, 400, 1);
    expect(path()).toBe("composer");
  });

  it("runs captures before the scene and scattering between the scene and the glow", () => {
    const { post, renderer, composed, path } = build();
    const order: string[] = [];
    post.addCapture(() => order.push("capture"));
    post.bloom.strength = 0;
    renderer.render.mockImplementation(() => order.push("scene"));
    post.render(0, 0);
    composed.mockImplementation(() => order.push("composer"));
    post.bloom.strength = 0.4;
    post.render(0, 0);
    expect(order).toEqual(["capture", "scene", "capture", "composer"]);
    post.bloom.strength = 0;
    const first = new ShaderPass(CopyShader);
    const second = new ShaderPass(CopyShader);
    post.addScattering(first);
    post.addScattering(second);
    const passes = post.composer.passes;
    expect(passes.slice(1, 4)).toEqual([first, second, post.bloom]);
    expect(path()).toBe("composer");
    first.enabled = second.enabled = false;
    expect(path()).toBe("direct");
  });

  it("warms the canvas and the scene target with every pass on, and only draws when asked", async () => {
    const { post, renderer, composed } = build();
    const compiled: unknown[] = [];
    renderer.compileAsync.mockImplementation(async () => { compiled.push(renderer.getRenderTarget()); });
    const prepare = vi.fn();
    await post.warm(false, prepare);
    // nothing is drawn, so the passes are compiled by hand
    expect(compiled).toEqual([null, post.composer.renderTarget2, post.bloom.targets[0], null]);
    expect(renderer.getRenderTarget()).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
    expect(composed).not.toHaveBeenCalled();
    post.bloom.enabled = false;
    composed.mockImplementation(() => {
      expect(prepare).toHaveBeenCalledOnce();
      expect(post.bloom.enabled).toBe(true);
    });
    await post.warm(true, prepare);
    expect(composed).toHaveBeenCalledOnce();
  });

  it("puts the canvas back when compiling fails", async () => {
    const { post, renderer, composed } = build();
    renderer.compileAsync.mockRejectedValue(new Error("boom"));
    await expect(post.warm(true, () => {})).rejects.toThrow("boom");
    expect(renderer.getRenderTarget()).toBeNull();
    expect(composed).not.toHaveBeenCalled();
  });

  it("warms only the canvas where the composer is never used", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { post, renderer, composed } = build({ counts: [] });
    await post.warm(true, () => {});
    expect(renderer.setRenderTarget).not.toHaveBeenCalled();
    expect(renderer.compileAsync).toHaveBeenCalledOnce();
    expect(renderer.render).toHaveBeenCalledOnce();
    expect(composed).not.toHaveBeenCalled();
  });

  it("frees every target and material it owns", () => {
    const { post } = build();
    const freed = new Set<unknown>();
    const scattering = new ShaderPass(CopyShader);
    post.addScattering(scattering);
    const owned = [
      post.composer.renderTarget1, post.composer.renderTarget2, ...bloomTargets(post),
      ...post.bloom.materials,
      scattering.material,
    ];
    for (const item of owned) (item as THREE.EventDispatcher<{ dispose: object }>).addEventListener("dispose", () => freed.add(item));
    post.dispose();
    expect(freed.size).toBe(owned.length);
  });
});

describe("volumetric lighting", () => {
  const settings = { bloom: false, volumetrics: "quarter" } as const;
  type Output = { uniforms: { scatter: { value: number } } };
  const output = (post: PostPipeline) => post.composer.passes.at(-1) as unknown as Output;
  const scene = (post: PostPipeline) => post.composer.renderTarget2;

  function lit(options: Parameters<typeof stubRenderer>[0] = { depthResolves: true }) {
    const made = build(options);
    made.post.configure(settings);
    made.post.air.sunDirection.set(0, 0.1, -1).normalize();
    return made;
  }

  it("samples resolved depth from the multisampled scene target and no other", () => {
    const { post } = lit();
    expect(scene(post).depthTexture).toBeInstanceOf(THREE.DepthTexture);
    expect(scene(post).samples).toBe(4);
    expect(post.composer.renderTarget1.depthTexture).toBeNull();
    expect(post.composer.renderTarget1.depthBuffer).toBe(false);
  });

  it("keeps multisampling and the plain atmosphere where depth does not resolve", () => {
    const { post, path } = lit({ depthResolves: false });
    post.air.sunStrength = 0.2;
    expect(scene(post).depthTexture).toBeNull();
    expect([scene(post).samples, scene(post).resolveDepthBuffer]).toEqual([4, false]);
    expect(path()).toBe("direct");
    expect(output(post).uniforms.scatter.value).toBe(0);
  });

  it("costs nothing where volumetric lighting is off", () => {
    const { post, renderer, path } = build({ depthResolves: true });
    post.configure({ bloom: false, volumetrics: "off" });
    post.air.sunStrength = 0.2;
    post.air.beamDensity = 1;
    expect(path()).toBe("direct");
    expect(renderer.readRenderTargetPixels).not.toHaveBeenCalled();
    expect(scene(post).depthTexture).toBeNull();
  });

  it("resolves depth and draws only while there is light to scatter", () => {
    const { post, path, draws } = lit();
    expect(path()).toBe("direct");
    post.air.sunStrength = 0.2;
    draws.length = 0;
    expect(path()).toBe("composer");
    expect(scene(post).resolveDepthBuffer).toBe(true);
    expect(output(post).uniforms.scatter.value).toBe(1);
    expect(post.lastFrame().effects.scattering).toBe(true);
    expect(draws.filter((t) => t && t.width === 200 && t.height === 100)).toHaveLength(1);
    expect(draws.filter((t) => t && t.samples > 0)).toEqual([scene(post)]);

    post.air.sunDirection.set(0, 0.1, 1).normalize();
    draws.length = 0;
    expect(path()).toBe("composer");
    expect(scene(post).resolveDepthBuffer).toBe(false);
    expect(output(post).uniforms.scatter.value).toBe(0);
    expect(draws).toHaveLength(2);

    post.air.sunStrength = 0;
    expect(path()).toBe("direct");
  });

  it("scatters headlights whichever way the camera faces", () => {
    const { post, path } = lit();
    post.air.sunStrength = 0;
    post.air.beamDensity = 0.8;
    post.air.lampMap = new THREE.Texture();
    post.air.lampPower = 380;
    expect(path()).toBe("composer");
    expect(output(post).uniforms.scatter.value).toBe(1);
  });

  it("draws the sun's flare over a composed frame, where its copy of the pixels still works", () => {
    const stub = stubRenderer({ depthResolves: true });
    const camera = new THREE.PerspectiveCamera();
    const post = new PostPipeline(stub.asRenderer, new THREE.Scene(), camera);
    post.resize(800, 400, 1);
    post.configure(settings);
    post.air.sunDirection.set(0, 0.1, -1).normalize();
    const lens = new THREE.Object3D();
    lens.position.set(0, 100, -1000);
    lens.updateMatrixWorld();
    post.flare = { lens, elements: [{ texture: new THREE.Texture(), size: 90, distance: 0, color: new THREE.Color() }] };
    const inComposer: boolean[] = [];
    const composed = vi.spyOn(post.composer, "render").mockImplementation(() => { inComposer.push(lens.visible); });
    const canvasDraws = () => stub.draws.filter((t) => t === null).length;

    post.air.sunStrength = 0.2;
    post.render(0, 0);
    expect(inComposer).toEqual([false]);
    expect(lens.visible).toBe(true);
    expect(canvasDraws()).toBe(1);

    // just off the screen: its ghosts still reach into the frame
    lens.position.set(0, 0, -1000);
    lens.position.x = 1.1 * 1000 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect;
    lens.updateMatrixWorld();
    stub.draws.length = 0;
    post.render(0, 0);
    expect(canvasDraws()).toBe(1);
    inComposer.length = 1;

    // the sun behind the camera: nothing to draw, and the flare is left alone
    post.air.sunDirection.set(0, 0.1, 1).normalize();
    lens.position.set(0, 100, 1000);
    lens.updateMatrixWorld();
    stub.draws.length = 0;
    post.render(0, 0);
    expect(inComposer).toEqual([false, true]);
    expect(canvasDraws()).toBe(0);
    composed.mockRestore();
    post.dispose();
  });

  it("leaves the flare and the mist to the canvas where volumetric lighting is off", () => {
    const { post, path } = build({ depthResolves: true });
    // (motion blur off too: it reads the scene's depth on its own account)
    post.configure({ bloom: true, motionBlur: false, volumetrics: "off" });
    const lens = new THREE.Object3D();
    lens.position.set(0, 100, -1000);
    post.flare = { lens, elements: [] };
    post.air.mist = 1;
    post.bloom.strength = 0;
    expect(path()).toBe("direct");
    expect(post.composer.renderTarget2.depthTexture).toBeNull();
    post.dispose();
  });

  it("keeps the depth for another holder and frees the scattering target when switched off", () => {
    const { post } = lit();
    const freed = vi.fn();
    (post as unknown as { volumetric: { target: THREE.WebGLRenderTarget } }).volumetric.target.addEventListener("dispose", freed);
    expect(post.claimDepth("occlusion", true)).toBe(true);
    post.configure({ bloom: false, volumetrics: "off" });
    expect(freed).toHaveBeenCalledOnce();
    expect(scene(post).depthTexture).not.toBeNull();
    post.claimDepth("occlusion", false);
    expect(scene(post).depthTexture).toBeNull();
    post.dispose();
  });

  it("keeps the flare the same whether or not there is light to scatter", () => {
    const stub = stubRenderer({ depthResolves: true });
    const camera = new THREE.PerspectiveCamera();
    const post = new PostPipeline(stub.asRenderer, new THREE.Scene(), camera);
    post.resize(800, 400, 1);
    post.configure({ bloom: true, volumetrics: "quarter" });
    post.bloom.strength = 0.5;
    const lens = new THREE.Object3D();
    lens.position.set(1.1 * 1000 * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * camera.aspect, 0, -1000);
    post.flare = { lens, elements: [{ texture: new THREE.Texture(), size: 90, distance: 0, color: new THREE.Color() }] };
    const inComposer: boolean[] = [];
    const composed = vi.spyOn(post.composer, "render").mockImplementation(() => { inComposer.push(lens.visible); });

    // with the glow idle, only the flare itself is left to keep the frame in the composer
    for (const [sunStrength, glow] of [[0.2, 0.5], [0, 0.5], [0.2, 0], [0, 0]]) {
      post.air.sunStrength = sunStrength;
      post.bloom.strength = glow;
      stub.draws.length = 0;
      post.render(0, 0);
      expect(stub.draws.filter((t) => t === null)).toHaveLength(1);
      expect(post.composer.renderTarget2.resolveDepthBuffer).toBe(true);
    }
    expect(inComposer).toEqual([false, false, false, false]);
    expect(lens.visible).toBe(true);
    composed.mockRestore();
    post.dispose();
  });

  it("releases the depth texture when switched off and everything when disposed", () => {
    const { post } = lit();
    const depth = scene(post).depthTexture!;
    const freed = vi.fn();
    depth.addEventListener("dispose", freed);
    post.configure({ bloom: false, volumetrics: "off" });
    expect(freed).toHaveBeenCalledOnce();
    expect(scene(post).depthTexture).toBeNull();
    expect(scene(post).samples).toBe(4);
    post.configure(settings);
    const again = vi.fn();
    scene(post).depthTexture!.addEventListener("dispose", again);
    post.dispose();
    expect(again).toHaveBeenCalledOnce();
  });
});

describe("shaders drawn into the multisampled scene", () => {
  // Multisampling can extrapolate a varying just below zero at an edge; pow() of that is NaN, and the glow spreads it over the frame.
  it.each([["lamp haze", lampHaze], ["road glow", roadGlow]] as const)("never raises a negative to a power in the %s", (_, make) => {
    const material = make(0xffffff);
    const bases = material.fragmentShader.split("pow(").slice(1);
    expect(bases.length).toBeGreaterThan(0);
    for (const base of bases) expect(base).toMatch(/^max\(/);
    material.dispose();
  });
});

describe("scattering warm-up", () => {
  it("draws the scattering once while loading, so clear weather leaves nothing to compile later", async () => {
    const stub = stubRenderer({ depthResolves: true });
    const post = new PostPipeline(stub.asRenderer, new THREE.Scene(), new THREE.PerspectiveCamera());
    post.resize(800, 400, 1);
    post.configure({ bloom: true, volumetrics: "quarter" });
    await post.warm(true, () => {});
    // its own target: a quarter of the frame each way, with no depth
    const scattered = () => stub.draws.filter((target) => target && target.width === 200 && target.height === 100 && !target.depthBuffer && target.texture.type === THREE.HalfFloatType);
    const volumetric = (post as unknown as { volumetric: { target: THREE.WebGLRenderTarget } }).volumetric;
    expect(scattered()).toContain(volumetric.target);
    post.dispose();
  }, 60_000);
});
