import { afterEach, expect, it, vi } from "vitest";
import { AudioEngine } from "../lib/audio/AudioEngine";
import { Ambience } from "../components/cruise/ambience";
import { vehicles } from "../lib/vehicles";

vi.mock("../lib/assets/Loader", () => ({ prefetch: vi.fn(async () => undefined), decodeAll: vi.fn(async () => new Map()) }));
vi.mock("../lib/audio/SynthEngine", () => ({ SynthEngine: { create: vi.fn(async () => ({ update() {}, dispose() {} })) } }));
afterEach(() => vi.unstubAllGlobals());

it("prepares buffers and continuous nodes once before ignition and resumes only on unlock", async () => {
  const contexts: Context[] = [];
  const param = () => ({ value: 0, setTargetAtTime: vi.fn() });
  const node = () => ({ gain: param(), frequency: param(), Q: param(), delayTime: param(), threshold: param(), ratio: param(), attack: param(), release: param(), playbackRate: param(), connect: (target: unknown) => target, disconnect() {}, start() {}, stop() {} });
  class Context {
    sampleRate = 48000;
    currentTime = 0;
    state = "suspended";
    destination = node();
    suspend = vi.fn(async () => undefined);
    resume = vi.fn(async () => { this.state = "running"; });
    close = vi.fn(async () => undefined);
    createGain = vi.fn(node);
    createBufferSource = vi.fn(node);
    createBiquadFilter = vi.fn(node);
    createDynamicsCompressor = vi.fn(node);
    createDelay = vi.fn(node);
    createOscillator = vi.fn(node);
    createBuffer = vi.fn((channels: number, length: number, rate: number) => {
      const data = Array.from({ length: channels }, () => new Float32Array(length));
      return { duration: length / rate, sampleRate: rate, getChannelData: (i: number) => data[i] };
    });
    constructor() { contexts.push(this); }
  }
  vi.stubGlobal("window", { AudioContext: Context });
  vi.stubGlobal("AudioContext", Context);
  vi.stubGlobal("document", { removeEventListener() {} });
  const audio = new AudioEngine(vehicles[0], { mode: "synth", masterGainDb: 0 });
  const ambience = new Ambience();
  const at = performance.now();
  audio.prepare();
  ambience.prepare();
  await audio.whenReady(2000);
  console.info(`audio preparation: ${(performance.now() - at).toFixed(3)} ms`);
  expect(contexts).toHaveLength(2);
  const counts = contexts.map(ctx => [ctx.createBuffer.mock.calls.length, ctx.createBufferSource.mock.calls.length, ctx.createGain.mock.calls.length]);
  expect(contexts.every(ctx => ctx.resume.mock.calls.length === 0)).toBe(true);
  audio.prepare(); ambience.prepare();
  audio.unlock(); ambience.unlock();
  audio.handleEvent({ type: "start" });
  expect(contexts.map(ctx => [ctx.createBuffer.mock.calls.length, ctx.createBufferSource.mock.calls.length, ctx.createGain.mock.calls.length])).toEqual(counts);
  expect(contexts.every(ctx => ctx.resume.mock.calls.length === 1)).toBe(true);
  audio.dispose(); ambience.dispose();
}, 60_000);
