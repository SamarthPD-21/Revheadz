import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { describe, expect, it } from "vitest";
import { stubRenderer } from "./stubRenderer";
import { compileInSceneTarget, depthResolveSupported, dropPostDepth, pinSceneTarget, sceneSampleCount, setSceneDepth, setSceneSamples } from "../components/cruise/composerTargets";

const renderer = {
  getPixelRatio: () => 1,
  getSize: (v: THREE.Vector2) => v.set(64, 64),
} as unknown as THREE.WebGLRenderer;

describe("composer targets", () => {
  it("picks up to four samples of what RGBA16F really supports", () => {
    const count = (options: Parameters<typeof stubRenderer>[0]) => sceneSampleCount(stubRenderer(options).asRenderer.getContext() as WebGL2RenderingContext);
    expect(count({ counts: [16, 8, 4, 2] })).toBe(4);
    expect(count({ counts: [2, 1] })).toBe(2);
    expect(count({ counts: [1] })).toBe(0);
    expect(count({ counts: [] })).toBe(0);
    expect(count({ floatTargets: false })).toBe(0);
  });
  it("multisamples only the scene target", () => {
    const c = new EffectComposer(renderer);
    setSceneSamples(c, 4);
    expect([c.renderTarget1.samples, c.renderTarget2.samples]).toEqual([0, 4]);
    setSceneSamples(c, 0);
    expect(c.renderTarget2.samples).toBe(0);
  });
  it("starts every render in the scene target whichever way the buffers were swapped", () => {
    const c = new EffectComposer(renderer);
    c.swapBuffers();
    pinSceneTarget(c);
    expect(c.readBuffer).toBe(c.renderTarget2);
    expect(c.writeBuffer).toBe(c.renderTarget1);
  });
  it("keeps depth only on the scene target", () => {
    const c = new EffectComposer(renderer);
    dropPostDepth(c);
    expect(c.renderTarget1.depthBuffer).toBe(false);
    expect(c.renderTarget2.depthBuffer).toBe(true);
  });
  it("compiles into the scene target and puts the previous target back", async () => {
    const c = new EffectComposer(renderer);
    c.swapBuffers();
    let during: unknown = null;
    let current: unknown = "canvas";
    const r = {
      getRenderTarget: () => current,
      setRenderTarget: (t: unknown) => (current = t),
      compileAsync: async () => {
        during = current;
        throw new Error("boom");
      },
    } as unknown as THREE.WebGLRenderer;
    await expect(compileInSceneTarget(r, c, new THREE.Scene(), new THREE.PerspectiveCamera())).rejects.toThrow("boom");
    expect(during).toBe(c.renderTarget2);
    expect(current).toBe("canvas");
  });
});

describe("scene depth", () => {
  it("adds and removes a sampleable depth texture without touching the samples", () => {
    const c = new EffectComposer(renderer);
    setSceneSamples(c, 4);
    setSceneDepth(c, true);
    const depth = c.renderTarget2.depthTexture!;
    expect(depth).toBeInstanceOf(THREE.DepthTexture);
    expect([c.renderTarget2.samples, c.renderTarget2.resolveDepthBuffer]).toEqual([4, false]);
    expect(c.renderTarget1.depthTexture).toBeNull();
    setSceneDepth(c, true);
    expect(c.renderTarget2.depthTexture).toBe(depth);
    setSceneDepth(c, false);
    expect([c.renderTarget2.depthTexture, c.renderTarget2.samples]).toEqual([null, 4]);
  });

  it("trusts depth resolve only when the depth drawn can be read back", () => {
    const supported = (options: Parameters<typeof stubRenderer>[0], samples = 4) => depthResolveSupported(stubRenderer(options).asRenderer, samples);
    expect(supported({ depthResolves: true })).toBe(true);
    expect(supported({ depthResolves: false })).toBe(false);
    expect(supported({ depthResolves: true }, 0)).toBe(false);
    const broken = stubRenderer({ depthResolves: true });
    broken.renderer.readRenderTargetPixels.mockImplementation(() => { throw new Error("lost"); });
    expect(depthResolveSupported(broken.asRenderer, 4)).toBe(false);
    expect(broken.renderer.getRenderTarget()).toBeNull();
  });
});
