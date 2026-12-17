import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PreviewSounds, PreviewState } from "../lib/audio/preview";

const sounds: PreviewSounds = { idle: "idle.mp3", rev: "rev.mp3", idleRpm: 900, revRpm: 6000 };
const audioBuffer = { duration: 3 } as AudioBuffer;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function audioParam() {
  return {
    value: 0,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
    setTargetAtTime: vi.fn(),
  };
}

class MockGain {
  gain = audioParam();
  connect = vi.fn((destination: unknown) => destination);
  disconnect = vi.fn();
}

class MockSource {
  start = vi.fn<(at: number) => void>();
  stop = vi.fn<(at: number) => void>();
  connect = (destination: MockGain) => destination;
  playbackRate = audioParam();
  onended: (() => void) | null = null;
}

class MockContext extends EventTarget {
  state = "running";
  destination = {};
  resume = vi.fn(async () => {});
  decodeAudioData = vi.fn(async () => audioBuffer);
  sources: MockSource[] = [];
  gains: MockGain[] = [];
  get currentTime() { return performance.now() / 1000; }

  createBufferSource() {
    const source = new MockSource();
    this.sources.push(source);
    return source;
  }

  createGain() {
    const gain = new MockGain();
    this.gains.push(gain);
    return gain;
  }
}

function recorder() {
  const states: PreviewState[] = [];
  return {
    onState: (state: PreviewState) => states.push(state),
    statuses: () => states.map(({ status }) => status),
    states,
  };
}

let preview: typeof import("../lib/audio/preview");
let context: MockContext;
let createContext: ReturnType<typeof vi.fn<() => MockContext>>;
let download: ReturnType<typeof vi.fn<(url: string) => Promise<Response>>>;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  context = new MockContext();
  createContext = vi.fn(function () { return context; });
  download = vi.fn(async () => new Response(new Uint8Array([1])));
  vi.stubGlobal("AudioContext", createContext);
  vi.stubGlobal("fetch", download);
  preview = await import("../lib/audio/preview");
});

afterEach(() => {
  preview.stopPreview();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("preview playback", () => {
  it("waits for resume, downloads, decoding and the scheduled start before reporting playing", async () => {
    const resumed = deferred<void>();
    const fetched = deferred<Response>();
    const decoded = deferred<AudioBuffer>();
    const log = recorder();
    context.resume.mockReturnValue(resumed.promise);
    download.mockReturnValueOnce(fetched.promise);
    context.decodeAudioData.mockReturnValue(decoded.promise);
    preview.playPreview({}, "car", "/car", sounds, log.onState);

    await vi.advanceTimersByTimeAsync(300);
    expect(log.statuses()).toEqual(["loading"]);
    expect(download).not.toHaveBeenCalled();

    resumed.resolve();
    await vi.advanceTimersByTimeAsync(200);
    expect(download).toHaveBeenCalledTimes(2);
    expect(context.sources).toHaveLength(0);

    fetched.resolve(new Response(new Uint8Array([1])));
    await vi.advanceTimersByTimeAsync(100);
    expect(context.decodeAudioData).toHaveBeenCalledTimes(2);
    expect(log.statuses()).toEqual(["loading"]);
    expect(context.sources).toHaveLength(0);

    decoded.resolve(audioBuffer);
    await vi.advanceTimersByTimeAsync(19);
    expect(context.sources).toHaveLength(2);
    const [idle, rev] = context.sources;
    const [[start]] = idle.start.mock.calls;
    expect(rev.start).toHaveBeenCalledWith(start);
    expect(log.statuses()).toEqual(["loading"]);

    await vi.advanceTimersByTimeAsync(4);
    expect(log.statuses()).toEqual(["loading", "playing"]);
    expect(log.states[1]).toMatchObject({ at: expect.closeTo(start * 1000) });
    const [[end]] = rev.stop.mock.calls;
    await vi.advanceTimersByTimeAsync(Math.ceil(end * 1000 - performance.now()));
    rev.onended?.();
    expect(log.statuses()).toEqual(["loading", "playing", "ready"]);
    expect(context.gains[0].disconnect).toHaveBeenCalledOnce();
  });

  it("skips playing when the start timer runs after the scheduled stop", async () => {
    const log = recorder();
    preview.playPreview({}, "car", "/car", sounds, log.onState);
    await vi.advanceTimersByTimeAsync(5);
    const [, rev] = context.sources;
    const [[end]] = rev.stop.mock.calls;

    vi.spyOn(context, "currentTime", "get").mockReturnValue(end + 0.01);
    await vi.advanceTimersByTimeAsync(50);

    expect(log.statuses()).toEqual(["loading", "ready"]);
    expect(context.gains[0].disconnect).toHaveBeenCalledOnce();
    expect(rev.onended).toBeNull();
  });

  it.each(["context", "resume", "download", "decode"] as const)("offers Retry after a %s failure and can play on retry", async (stage) => {
    const failure = new Error(stage);
    if (stage === "context") createContext.mockImplementationOnce(function () { throw failure; });
    if (stage === "resume") context.resume.mockRejectedValueOnce(failure);
    if (stage === "download") download.mockRejectedValue(failure);
    if (stage === "decode") context.decodeAudioData.mockRejectedValue(failure);

    const owner = {};
    const log = recorder();
    preview.playPreview(owner, "car", "/car", sounds, log.onState);
    await vi.advanceTimersByTimeAsync(100);
    expect(log.statuses()).toEqual(["loading", "retry"]);
    expect(context.sources).toHaveLength(0);

    download.mockImplementation(async () => new Response(new Uint8Array([1])));
    context.decodeAudioData.mockResolvedValue(audioBuffer);
    expect(preview.playPreview(owner, "car", "/car", sounds, log.onState)).toBe(true);
    await vi.advanceTimersByTimeAsync(50);
    expect(log.statuses()).toEqual(["loading", "retry", "loading", "playing"]);
  });

  it("toggles a pending request off on a second tap and ignores its completion after the next tap", async () => {
    const decoded = deferred<AudioBuffer>();
    context.decodeAudioData.mockReturnValueOnce(decoded.promise);
    const owner = {};
    const log = recorder();
    const tap = () => preview.playPreview(owner, "car", "/car", sounds, log.onState);
    expect(tap()).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(tap()).toBe(false);
    expect(tap()).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    decoded.resolve(audioBuffer);
    await vi.advanceTimersByTimeAsync(100);
    expect(log.statuses()).toEqual(["loading", "ready", "loading", "playing"]);
    expect(context.sources).toHaveLength(2);
  });

  it("ignores out-of-order failures and successes after replacing the car", async () => {
    const decoded = deferred<AudioBuffer>();
    const failed = deferred<AudioBuffer>();
    context.decodeAudioData.mockReturnValueOnce(decoded.promise).mockReturnValueOnce(failed.promise);
    const owner = {};
    const old = recorder();
    const next = recorder();
    preview.playPreview(owner, "old", "/old", sounds, old.onState);
    await vi.advanceTimersByTimeAsync(0);
    preview.playPreview(owner, "next", "/next", sounds, next.onState);
    await vi.advanceTimersByTimeAsync(100);
    failed.reject(new Error("Late decode failure"));
    decoded.resolve(audioBuffer);
    await vi.advanceTimersByTimeAsync(100);
    expect(old.statuses()).toEqual(["loading", "ready"]);
    expect(next.statuses()).toEqual(["loading", "playing"]);
    expect(context.sources).toHaveLength(2);
  });

  it("cancels scheduled audio before its start and can detach its listener on unmount", async () => {
    const owner = {};
    const log = recorder();
    preview.playPreview(owner, "car", "/car", sounds, log.onState);
    await vi.advanceTimersByTimeAsync(5);
    expect(context.sources).toHaveLength(2);

    preview.stopPreview(owner, false);
    await vi.advanceTimersByTimeAsync(100);
    expect(log.statuses()).toEqual(["loading"]);
    expect(context.sources[0].stop).toHaveBeenLastCalledWith(0.005);
    expect(context.gains[0].disconnect).toHaveBeenCalledOnce();
  });

  it("fades a playing preview on replacement and ignores its ended event", async () => {
    const owner = {};
    const old = recorder();
    const next = recorder();
    preview.playPreview(owner, "car", "/car", sounds, old.onState);
    await vi.advanceTimersByTimeAsync(100);
    preview.playPreview({}, "car", "/car", sounds, next.onState);
    expect(context.gains[0].gain.setTargetAtTime).toHaveBeenCalledWith(0, 0.1, 0.04);
    expect(context.sources[1].stop).toHaveBeenLastCalledWith(0.35);

    preview.stopPreview(owner, false);
    await vi.advanceTimersByTimeAsync(250);
    context.sources[1].onended?.();
    expect(old.statuses()).toEqual(["loading", "playing", "ready"]);
    expect(next.statuses()).toEqual(["loading", "playing"]);
  });

  it("stops and detaches scheduled audio when the context is interrupted, so a later resume cannot revive it", async () => {
    const log = recorder();
    preview.playPreview({}, "old", "/old", sounds, log.onState);
    await vi.advanceTimersByTimeAsync(100);
    expect(log.statuses()).toEqual(["loading", "playing"]);
    const [idle, rev] = context.sources;

    context.state = "suspended";
    context.dispatchEvent(new Event("statechange"));
    expect(log.statuses()).toEqual(["loading", "playing", "retry"]);
    expect(idle.stop).toHaveBeenCalledTimes(2);
    expect(rev.stop).toHaveBeenCalledTimes(2);
    expect(context.gains[0].disconnect).toHaveBeenCalledOnce();
    expect(rev.onended).toBeNull();

    const next = recorder();
    preview.playPreview({}, "next", "/next", sounds, next.onState);
    context.state = "running";
    context.dispatchEvent(new Event("statechange"));
    await vi.advanceTimersByTimeAsync(100);
    expect(log.statuses()).toEqual(["loading", "playing", "retry"]);
    expect(next.statuses()).toEqual(["loading", "playing"]);
    expect(context.sources).toHaveLength(4);
  });

  it("disconnects a replaced preview when the context is interrupted during its fade", async () => {
    const old = recorder();
    const next = recorder();
    preview.playPreview({}, "old", "/old", sounds, old.onState);
    await vi.advanceTimersByTimeAsync(100);
    const [idle, rev] = context.sources;
    preview.playPreview({}, "next", "/next", sounds, next.onState);
    expect(rev.stop).toHaveBeenLastCalledWith(0.35);
    expect(context.gains[0].disconnect).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(5);
    context.state = "suspended";
    context.dispatchEvent(new Event("statechange"));
    expect(idle.stop).toHaveBeenLastCalledWith(0.105);
    expect(rev.stop).toHaveBeenLastCalledWith(0.105);
    expect(context.gains[0].disconnect).toHaveBeenCalledOnce();
    expect(rev.onended).toBeNull();
    expect(old.statuses()).toEqual(["loading", "playing", "ready"]);
    expect(next.statuses()).toEqual(["loading", "retry"]);

    context.state = "running";
    context.dispatchEvent(new Event("statechange"));
    expect(preview.playPreview({}, "next", "/next", sounds, next.onState)).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(old.statuses()).toEqual(["loading", "playing", "ready"]);
    expect(next.statuses()).toEqual(["loading", "retry", "loading", "playing"]);
  });

  it("stops scheduled audio when the context is interrupted before the audible start", async () => {
    const log = recorder();
    preview.playPreview({}, "car", "/car", sounds, log.onState);
    await vi.advanceTimersByTimeAsync(5);
    expect(context.sources).toHaveLength(2);
    context.state = "suspended";
    context.dispatchEvent(new Event("statechange"));
    await vi.advanceTimersByTimeAsync(100);
    expect(log.statuses()).toEqual(["loading", "retry"]);
    expect(context.sources[1].stop).toHaveBeenCalledTimes(2);
    expect(context.gains[0].disconnect).toHaveBeenCalledOnce();
  });

  it("removes its statechange listener after natural completion and after each cancellation fade ends", async () => {
    const add = vi.spyOn(context, "addEventListener");
    const remove = vi.spyOn(context, "removeEventListener");
    const owner = {};
    const log = recorder();
    preview.playPreview(owner, "car", "/car", sounds, log.onState);
    await vi.advanceTimersByTimeAsync(100);
    const [[, listener]] = add.mock.calls;
    const [, rev] = context.sources;
    const [[end]] = rev.stop.mock.calls;
    await vi.advanceTimersByTimeAsync(Math.ceil(end * 1000 - performance.now()));
    rev.onended?.();
    expect(log.statuses()).toEqual(["loading", "playing", "ready"]);
    expect(remove).toHaveBeenCalledWith("statechange", listener);

    for (let i = 0; i < 3; i++) {
      preview.playPreview(owner, "car", "/car", sounds, log.onState);
      await vi.advanceTimersByTimeAsync(100);
      preview.stopPreview(owner);
      expect(remove).toHaveBeenCalledTimes(i + 1);
      await vi.advanceTimersByTimeAsync(250);
      context.sources.at(-1)?.onended?.();
      expect(remove).toHaveBeenCalledTimes(i + 2);
    }
    expect(remove).toHaveBeenCalledTimes(add.mock.calls.length);
  });
});
