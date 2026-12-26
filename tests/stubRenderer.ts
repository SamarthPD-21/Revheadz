import * as THREE from "three";
import { vi } from "vitest";

/** A renderer without a graphics context: sizes, targets and calls, as far as the post pipeline needs them. */
export function stubRenderer({ counts = [8, 4, 2], floatTargets = true, depthResolves = false } = {}) {
  let ratio = 1;
  let width = 300;
  let height = 150;
  let target: THREE.WebGLRenderTarget | null = null;
  /** The target of every draw, in order; null is the canvas. */
  const draws: (THREE.WebGLRenderTarget | null)[] = [];
  const gl = {
    RENDERBUFFER: 1, RGBA16F: 2, SAMPLES: 3,
    getExtension: () => (floatTargets ? {} : null),
    getInternalformatParameter: () => Int32Array.from(counts),
    FRAMEBUFFER: 4, FRAMEBUFFER_COMPLETE: 5, NO_ERROR: 0,
    checkFramebufferStatus: () => 5,
    getError: () => 0,
  };
  const renderer = {
    getContext: () => gl,
    getPixelRatio: () => ratio,
    setPixelRatio: vi.fn((value: number) => { ratio = value; }),
    setSize: vi.fn((w: number, h: number) => { width = w; height = h; }),
    getSize: (v: THREE.Vector2) => v.set(width, height),
    getDrawingBufferSize: (v: THREE.Vector2) => v.set(Math.floor(width * ratio), Math.floor(height * ratio)),
    getRenderTarget: () => target,
    setRenderTarget: vi.fn((next: THREE.WebGLRenderTarget | null) => { target = next; }),
    compileAsync: vi.fn(async () => {}),
    render: vi.fn(() => { draws.push(target); }),
    autoClear: true,
    readRenderTargetPixels: vi.fn((_target: unknown, _x: number, _y: number, _w: number, _h: number, out: Uint8Array) => { out[0] = depthResolves ? 128 : 255; }),
    outputColorSpace: THREE.SRGBColorSpace,
    toneMapping: THREE.NeutralToneMapping,
    toneMappingExposure: 1.1,
    clear: () => {},
    clearDepth: () => {},
    getClearColor: (color: THREE.Color) => color,
    getClearAlpha: () => 1,
    setClearColor: () => {},
    shadowMap: { needsUpdate: false },
    info: { programs: [] as { isReady(): boolean }[] },
  };
  return { renderer, gl, draws, asRenderer: renderer as unknown as THREE.WebGLRenderer };
}
