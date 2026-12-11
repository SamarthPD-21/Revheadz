import { pick } from "./util";

export interface OneShotBuffers {
  start: AudioBuffer;
  stop: AudioBuffer;
  shift: AudioBuffer[];
  backfire: AudioBuffer[];
  /** Clusters of small overrun pops. */
  crackle: AudioBuffer[];
  blowoff: AudioBuffer[];
}

export type OneShotKind = "start" | "stop" | "shift" | "backfire" | "crackle" | "blowoff";

const MAX_SIMULTANEOUS = 4;

/** Fire-and-forget sounds: starter, stop, gear shifts, backfire pops. */
export class OneShots {
  private disposed = false;
  private readonly voices: { source: AudioBufferSourceNode; gain: GainNode; busy: boolean }[] = [];

  constructor(
    ctx: AudioContext,
    private readonly buffers: OneShotBuffers,
    destination: AudioNode,
  ) {
    for (let i = 0; i < MAX_SIMULTANEOUS; i++) {
      const gain = ctx.createGain();
      gain.connect(destination);
      const voice = { source: ctx.createBufferSource(), gain, busy: false };
      const ended = () => {
        voice.source.disconnect();
        if (this.disposed) return;
        voice.source = ctx.createBufferSource();
        voice.source.connect(gain);
        voice.source.onended = ended;
        voice.busy = false;
      };
      voice.source.connect(gain);
      voice.source.onended = ended;
      this.voices.push(voice);
    }
  }

  /** `offset` starts that far (s) into the sound, e.g. to catch up with a start requested while loading. */
  play(kind: OneShotKind, opts?: { gain?: number; rate?: number; index?: number; offset?: number }): void {
    if (this.disposed) return;
    let voice: typeof this.voices[number] | undefined;
    for (let i = 0; i < this.voices.length; i++) if (!this.voices[i].busy) { voice = this.voices[i]; break; }
    if (!voice) return;
    const b = this.buffers;
    let buffer: AudioBuffer;
    if (kind === "start" || kind === "stop") buffer = b[kind];
    else {
      const list = b[kind];
      if (!list.length) return;
      buffer = opts?.index !== undefined ? list[Math.min(opts.index, list.length - 1)] : kind === "shift" ? list[0] : pick(list);
    }
    const offset = Math.max(0, opts?.offset ?? 0);
    if (offset >= buffer.duration - 0.05) return;
    const src = voice.source;
    const gain = voice.gain;
    src.buffer = buffer;
    src.playbackRate.value = 1;
    gain.gain.value = 1;
    if (kind === "backfire" || kind === "crackle") {
      // random pitch (+-8%) and level so repeats don't sound copied
      src.playbackRate.value = 1 + (Math.random() * 2 - 1) * 0.08;
      gain.gain.value = 0.6 + Math.random() * 0.4;
    } else if (kind === "blowoff") {
      gain.gain.value = 0.8 + Math.random() * 0.2;
    } else if (kind === "shift") {
      // a subtle, consistent gearbox clunk: the engine note change carries the shift
      gain.gain.value = 0.4;
    }
    if (opts?.gain !== undefined) gain.gain.value *= opts.gain;
    if (opts?.rate !== undefined) src.playbackRate.value *= opts.rate;
    voice.busy = true;
    src.start(0, offset);
  }

  dispose(): void {
    this.disposed = true;
    for (const voice of this.voices) {
      voice.source.onended = null;
      if (voice.busy) {
        try { voice.source.stop(); } catch {}
      }
      voice.source.disconnect();
      voice.gain.disconnect();
    }
  }
}
