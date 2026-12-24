import { decodeAll } from "../assets/Loader";
import { versioned } from "../assets/versioned";
import { shuffleLoop } from "./loopShuffle";

/** What the garage needs to play a quick rev of a vehicle: its idle loop and one high on-load loop. */
export interface PreviewSounds {
  idle: string;
  idleRpm: number;
  rev: string;
  revRpm: number;
}

/** The blip's timeline, in seconds from when it starts sounding: rev up, hold at the top, fall back. */
export const BLIP = { rise: 0.45, top: 0.9, fall: 1.25, end: 2.05 } as const;

/** Roughly where a rev counter would read `t` seconds into the blip (for a needle drawn alongside it). */
export function blipRpm(t: number, s: Pick<PreviewSounds, "idleRpm" | "revRpm">): number {
  if (t <= BLIP.rise || t >= BLIP.end) return s.idleRpm;
  if (t < BLIP.top) return s.idleRpm * (s.revRpm / s.idleRpm) ** ((t - BLIP.rise) / (BLIP.top - BLIP.rise));
  if (t <= BLIP.fall) return s.revRpm;
  return s.revRpm * (s.idleRpm / s.revRpm) ** ((t - BLIP.fall) / (BLIP.end - BLIP.fall));
}

export type PreviewState =
  | { status: "ready" | "loading" | "retry" }
  | { status: "playing"; at: number };

interface PreviewRequest {
  owner: object;
  id: string;
  stop: (notify: boolean) => void;
}

let ctx: AudioContext | null = null;
let current: PreviewRequest | null = null;

/** Toggles a preview from a user gesture. A different preview replaces the current one. */
export function playPreview(
  owner: object,
  id: string,
  base: string,
  sounds: PreviewSounds,
  onState: (state: PreviewState) => void,
): boolean {
  if (current?.owner === owner && current.id === id) {
    stopPreview(owner);
    return false;
  }
  stopPreview();

  let stopAudio: (() => void) | undefined;
  const finish = (status: "ready" | "retry") => {
    if (current !== request) return;
    current = null;
    stopAudio = undefined;
    onState({ status });
  };
  const request: PreviewRequest = {
    owner,
    id,
    stop(notify) {
      const wasCurrent = current === request;
      if (wasCurrent) current = null;
      const stop = stopAudio;
      stopAudio = undefined;
      stop?.();
      if (wasCurrent && notify) onState({ status: "ready" });
    },
  };
  current = request;
  onState({ status: "loading" });

  void start();
  return true;

  async function start() {
    try {
      if (!ctx || ctx.state === "closed") ctx = new AudioContext();
      const ac = ctx;
      await ac.resume();
      if (current !== request) return;
      if (ac.state !== "running") throw new Error("Preview audio context is unavailable");

      const idleUrl = versioned(`${base}/${sounds.idle}`);
      const revUrl = versioned(`${base}/${sounds.rev}`);
      const buffers = await decodeAll(ac, [idleUrl, revUrl]);
      if (current !== request) return;
      if (ac.state !== "running") throw new Error("Preview audio context is unavailable");

      stopAudio = scheduleBlip(
        ac,
        sounds,
        buffers.get(idleUrl)!,
        buffers.get(revUrl)!,
        (at) => {
          if (current === request) onState({ status: "playing", at });
        },
        finish,
      );
    } catch {
      finish("retry");
    }
  }
}

function scheduleBlip(
  ac: AudioContext,
  s: PreviewSounds,
  idleBuffer: AudioBuffer,
  revBuffer: AudioBuffer,
  onStart: (at: number) => void,
  finish: (status: "ready" | "retry") => void,
): () => void {
  const out = ac.createGain();
  out.gain.value = 0.7;

  const idle = ac.createBufferSource();
  idle.buffer = shuffleLoop(ac, idleBuffer, { rpm: s.idleRpm, seconds: 3 });
  idle.loop = true;
  const idleGain = ac.createGain();
  idle.connect(idleGain).connect(out);

  const rev = ac.createBufferSource();
  rev.buffer = shuffleLoop(ac, revBuffer, { rpm: s.revRpm, seconds: 3 });
  rev.loop = true;
  const revGain = ac.createGain();
  rev.connect(revGain).connect(out);

  const t0 = ac.currentTime + 0.02;
  // the rev loop starts pitched down near idle, sweeps up to its own rpm, holds, and falls back
  const low = Math.min(1, Math.max(0.3, (s.idleRpm * 1.4) / s.revRpm));
  const tUp = t0 + BLIP.rise;
  const tTop = t0 + BLIP.top;
  const tFall = t0 + BLIP.fall;
  const tEnd = t0 + BLIP.end;
  const down = BLIP.end - BLIP.fall;

  idleGain.gain.setValueAtTime(0, t0);
  idleGain.gain.linearRampToValueAtTime(0.8, t0 + 0.06);
  idleGain.gain.setValueAtTime(0.8, tUp);
  idleGain.gain.linearRampToValueAtTime(0.05, tUp + 0.2);
  idleGain.gain.setValueAtTime(0.05, tFall + down * 0.5);
  idleGain.gain.linearRampToValueAtTime(0.7, tEnd);
  idleGain.gain.linearRampToValueAtTime(0, tEnd + 0.5);

  rev.playbackRate.setValueAtTime(low, t0);
  rev.playbackRate.setValueAtTime(low, tUp);
  rev.playbackRate.exponentialRampToValueAtTime(1, tTop);
  rev.playbackRate.setValueAtTime(1, tFall);
  rev.playbackRate.exponentialRampToValueAtTime(low, tEnd);
  revGain.gain.setValueAtTime(0, t0);
  revGain.gain.setValueAtTime(0, tUp);
  revGain.gain.linearRampToValueAtTime(1, tUp + 0.15);
  revGain.gain.setValueAtTime(1, tFall);
  revGain.gain.linearRampToValueAtTime(0.35, tFall + down * 0.6);
  revGain.gain.linearRampToValueAtTime(0, tEnd + 0.1);

  const stopAt = tEnd + 0.55;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const unwatch = () => {
    clearTimeout(timer);
    ac.removeEventListener("statechange", onContextChange);
  };
  const haltNow = () => {
    unwatch();
    rev.onended = null;
    out.disconnect();
    if (ac.state === "closed") return;
    const now = ac.currentTime;
    idle.stop(now);
    rev.stop(now);
  };
  function onContextChange() {
    if (ac.state === "running") return;
    haltNow();
    finish("retry");
  }
  const disconnect = () => {
    unwatch();
    rev.onended = null;
    out.disconnect();
    finish("ready");
  };
  const waitForStart = () => {
    const now = ac.currentTime;
    const remaining = t0 - now;
    if (ac.state !== "running") {
      haltNow();
      finish("retry");
    } else if (now >= stopAt) {
      disconnect();
    } else if (remaining > 0) {
      timer = setTimeout(waitForStart, Math.max(1, remaining * 1000));
    } else {
      onStart(performance.now() + remaining * 1000);
    }
  };

  const started: AudioBufferSourceNode[] = [];
  try {
    idle.start(t0);
    started.push(idle);
    rev.start(t0);
    started.push(rev);
    idle.stop(stopAt);
    rev.stop(stopAt);
    out.connect(ac.destination);
  } catch (error) {
    if (ac.state !== "closed") {
      for (const source of started) source.stop();
    }
    out.disconnect();
    throw error;
  }

  rev.onended = disconnect;
  ac.addEventListener("statechange", onContextChange);
  timer = setTimeout(waitForStart, (t0 - ac.currentTime) * 1000);

  return () => {
    const now = ac.currentTime;
    if (ac.state !== "running" || now < t0) {
      haltNow();
    } else {
      clearTimeout(timer);
      if (now < stopAt) {
        out.gain.cancelScheduledValues(now);
        out.gain.setTargetAtTime(0, now, 0.04);
        idle.stop(Math.min(stopAt, now + 0.25));
        rev.stop(Math.min(stopAt, now + 0.25));
      }
    }
  };
}

export function stopPreview(owner?: object, notify = true): void {
  if (current && (!owner || current.owner === owner)) current.stop(notify);
}
