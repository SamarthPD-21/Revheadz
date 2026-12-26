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
    post.configure({ ...graphics, shake: false });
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
