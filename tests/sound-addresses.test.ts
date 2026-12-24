import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import versions from "../lib/assets/versions.json";
import { getVehicle, referencedSoundFiles, vehicleBaseUrl } from "../lib/vehicles";
import { garageList } from "../lib/vehicles/garage";

vi.mock("../lib/audio/SynthEngine", () => ({ SynthEngine: { create: async () => null } }));
vi.mock("../lib/audio/proceduralOneShots", () => ({
  proceduralStart: () => ({ duration: 1 }),
  proceduralStop: () => ({ duration: 1 }),
  proceduralShift: () => ({ duration: 1 }),
}));
vi.mock("../lib/audio/exhaustPops", () => ({ exhaustPops: () => ({ bangs: [], crackles: [] }) }));

function param() {
  return {
    value: 0,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
  };
}

function node() {
  return {
    gain: param(), frequency: param(), delayTime: param(), threshold: param(),
    ratio: param(), attack: param(), release: param(), playbackRate: param(),
    connect: (target: unknown) => target,
    disconnect: vi.fn(),
  };
}

function source() {
  return { ...node(), buffer: null as AudioBuffer | null, loop: false, start: vi.fn(), stop: vi.fn() };
}

class Context extends EventTarget {
  state = "running";
  currentTime = 0;
  destination = node();
  sources: ReturnType<typeof source>[] = [];
  decodeAudioData = vi.fn(async () => ({ duration: 3 }) as AudioBuffer);
  suspend = vi.fn(async () => { this.state = "suspended"; });
  resume = vi.fn(async () => { this.state = "running"; });
  close = vi.fn(async () => { this.state = "closed"; });
  createGain = node;
  createBiquadFilter = node;
  createDynamicsCompressor = node;
  createDelay = node;
  createBufferSource() {
    const s = source();
    this.sources.push(s);
    return s;
  }
}

let loader: typeof import("../lib/assets/Loader");
let fetchSound: ReturnType<typeof vi.fn<(url: string) => Promise<Response>>>;
let context: Context;
let canPlayType: ReturnType<typeof vi.fn<() => string>>;

beforeEach(async () => {
  vi.resetModules();
  context = new Context();
  canPlayType = vi.fn(() => "probably");
  fetchSound = vi.fn(async () => new Response(new Uint8Array([1])));
  vi.stubGlobal("fetch", fetchSound);
  vi.stubGlobal("document", {
    createElement: () => ({ canPlayType }),
    addEventListener() {},
    removeEventListener() {},
  });
  const AudioContext = class { constructor() { return context; } };
  vi.stubGlobal("window", { AudioContext });
  vi.stubGlobal("AudioContext", AudioContext);
  loader = await import("../lib/assets/Loader");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("sound format selection", () => {
  it.each([
    ["ogg", "mp3", ""],
    ["mp3", "ogg", ""],
    ["ogg", "mp3", "?v=abc123"],
    ["mp3", "ogg", "?v=abc123&name=other.mp3"],
    ["ogg", "mp3", "?v=abc123#rev"],
    ["mp3", "ogg", "#rev"],
  ])("changes %s to %s with query '%s'", async (from, to, query) => {
    canPlayType.mockReturnValue(to === "ogg" ? "probably" : "");
    await loader.prefetch([`/sounds/idle.${from}${query}`]);
    expect(fetchSound).toHaveBeenCalledExactlyOnceWith(`/sounds/idle.${to}${query}`);
  });

  it("reuses the prefetched ogg and requests the same version of the mp3 on decode failure", async () => {
    const address = "/sounds/idle.ogg?v=abc123";
    const buffer = { duration: 3 } as AudioBuffer;
    context.decodeAudioData.mockRejectedValueOnce(new Error("Unsupported format")).mockResolvedValueOnce(buffer);
    await loader.prefetch([address]);
    const decoded = await loader.decodeAll(context as unknown as BaseAudioContext, [address]);
    expect(fetchSound.mock.calls).toEqual([[address], ["/sounds/idle.mp3?v=abc123"]]);
    expect(decoded.get(address)).toBe(buffer);
  });
});

describe("versioned vehicle sounds", () => {
  const car = getVehicle("lexus_lfa")!;
  const base = vehicleBaseUrl(car.id);
  const version = versions.lexus_lfa.sounds;
  const address = (file: string) => `${base}/sounds/${file}?v=${version}`;

  it("uses the same addresses for prefetch, decoding, loops and recorded one-shots", async () => {
    expect(car.ui.recorded).toBe(true);
    const prefetch = vi.spyOn(loader, "prefetch");
    const decodeAll = vi.spyOn(loader, "decodeAll");
    const { AudioEngine } = await import("../lib/audio/AudioEngine");
    const engine = new AudioEngine(car);
    try {
      engine.attach();
      await engine.download();
      engine.prepare();
      await engine.whenReady(5000);
      expect(engine.loadStatus).toBe("ready");

      const expected = new Set(referencedSoundFiles(car).map(address));
      expect(prefetch).toHaveBeenCalledTimes(2);
      for (const [urls] of prefetch.mock.calls) expect(new Set(urls)).toEqual(expected);
      expect(decodeAll).toHaveBeenCalledOnce();
      expect(new Set(decodeAll.mock.calls[0][1])).toEqual(expected);
      expect(new Set(fetchSound.mock.calls.map(([url]) => url))).toEqual(expected);
      expect(fetchSound).toHaveBeenCalledTimes(expected.size);

      const decoded = await decodeAll.mock.results[0].value!;
      const loops = [...car.audio.onLoad!, ...car.audio.offLoad!, car.audio.idle!];
      expect(context.sources.filter((s) => s.loop).map((s) => s.buffer)).toEqual(loops.map((ref) => decoded.get(address(ref.file))));
      engine.handleEvent({ type: "start" });
      engine.handleEvent({ type: "stop" });
      expect(context.sources.filter((s) => !s.loop && s.start.mock.calls.length).map((s) => s.buffer)).toEqual([
        decoded.get(address(car.audio.oneShots!.start!)),
        decoded.get(address(car.audio.oneShots!.stop!)),
      ]);
    } finally {
      engine.dispose();
    }
  }, 60_000);

  it("uses the car's sound version for both garage preview loops", async () => {
    const card = garageList().find((v) => v.id === car.id)!;
    const sounds = card.preview!;
    const decodeAll = vi.spyOn(loader, "decodeAll");
    const { playPreview, stopPreview } = await import("../lib/audio/preview");
    try {
      playPreview({}, card.id, card.base, sounds, vi.fn());
      await vi.waitFor(() => expect(context.sources).toHaveLength(2));
      const urls = [sounds.idle, sounds.rev].map((file) => `${base}/${file}?v=${version}`);
      expect(decodeAll).toHaveBeenCalledExactlyOnceWith(context, urls);
      expect(fetchSound.mock.calls).toEqual(urls.map((url) => [url]));
      const decoded = await decodeAll.mock.results[0].value!;
      expect(context.sources.map((s) => s.buffer)).toEqual(urls.map((url) => decoded.get(url)));
    } finally {
      stopPreview();
    }
  });
});
