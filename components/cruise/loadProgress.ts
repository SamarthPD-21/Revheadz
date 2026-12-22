/**
 * What the cruise loading screen shows: the road being laid, the car's model downloading and its
 * engine sounds downloading, each 0 to 1, then the last stretch of real preparation (lighting,
 * audio, shader compilation and the first frame), rolled into one bar and a line saying what it's on.
 */
export interface LoadParts {
  road: number;
  /** 1 once the model is in, failed, or there's no model to wait for. */
  model: number;
  sound: number;
  /** Final preparation milestones, each 0 or 1. Left out they count as not done. */
  lighting?: number;
  audio?: number;
  compiled?: number;
  /** 1 once a normal scene frame has been drawn with the requested graphics. */
  presented?: number;
  /** True once the downloads are over (or given up on) and the final preparation has begun. */
  preparing?: boolean;
}

export interface LoadView {
  /** 0 to 1, never going backwards for the same parts, and 1 only after the first frame is drawn. */
  share: number;
  stage: string;
}

/** The road is most of the wait on a phone; the model is the biggest download. */
const WEIGHTS = { road: 0.5, model: 0.35, sound: 0.15 } as const;
/** The last share of the bar belongs to preparing the first frame. */
export const PREPARE_SHARE = 0.15;
const PREPARE_WEIGHTS = { lighting: 0.25, audio: 0.15, compiled: 0.4, presented: 0.2 } as const;
/** Until the first frame is drawn the bar stays under this, so it never rounds to 100. */
const PRE_PRESENT_CAP = 0.99;
export const PREPARE_STAGE = "Preparing the first frame";

const clamp01 = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

export function pickDifferentSeed(current: number): number {
  let next = 1 + Math.floor(Math.random() * 9999);
  if (next === current) next = (next % 9999) + 1;
  return next;
}

export function loadView(p: LoadParts): LoadView {
  const road = clamp01(p.road);
  const model = clamp01(p.model);
  const sound = clamp01(p.sound);
  const lighting = clamp01(p.lighting);
  const audio = clamp01(p.audio);
  const compiled = clamp01(p.compiled);
  const presented = clamp01(p.presented) === 1;
  const preparing = Boolean(p.preparing) || presented || (road === 1 && model === 1 && sound === 1);
  const downloads = preparing ? 1 : road * WEIGHTS.road + model * WEIGHTS.model + sound * WEIGHTS.sound;
  const prepared = lighting * PREPARE_WEIGHTS.lighting + audio * PREPARE_WEIGHTS.audio + compiled * PREPARE_WEIGHTS.compiled + (presented ? PREPARE_WEIGHTS.presented : 0);
  const raw = downloads * (1 - PREPARE_SHARE) + prepared * PREPARE_SHARE;
  const share = presented ? 1 : Math.min(PRE_PRESENT_CAP, raw);
  const stage = road < 1 && !p.preparing ? "Laying the road"
    : preparing ? (presented ? "Almost ready" : PREPARE_STAGE)
    : model < 1 ? "Bringing the car out"
    : sound < 1 ? "Loading the engine sounds"
    : PREPARE_STAGE;
  return { share, stage };
}

/** A view that never goes backwards, for one load. Start a new one for a new road. */
export function createLoadTracker() {
  let best = 0;
  let stage = "";
  return {
    view(p: LoadParts): LoadView {
      const v = loadView(p);
      if (v.share > best) best = v.share;
      // once preparation is named it stays named
      if (stage === PREPARE_STAGE && v.stage !== "Almost ready") return { share: best, stage };
      stage = v.stage;
      return { share: best, stage };
    },
  };
}

/**
 * Why a start was given up: no WebGL at all, the graphics context was lost and stayed lost, a
 * preparation step failed, or nothing moved for far longer than any healthy start takes.
 */
export type LoadFailure = "unsupported" | "lost" | "rejected" | "stalled";

/** Longest a shown page may go without any preparation moving before the start is given up. */
export const LOAD_STALL_MS = 60_000;
/** How long the graphics context may stay lost on a shown page before the start is given up. */
export const LOAD_LOST_MS = 3_000;
/** Without progress for this long the loading screen says it is still working. */
export const LOAD_SLOW_MS = 8_000;
const WATCH_POLL_MS = 500;
/** One check never counts more than this: a busy, throttled or sleeping page isn't a stalled one. */
const WATCH_STEP_MAX_MS = 2_000;

export type LoadWatchState = "watching" | "done" | "failed" | "cancelled";

export interface LoadWatchOptions {
  /** True while the renderer's context is lost. */
  isLost: () => boolean;
  /** Whether the page starts out hidden. */
  hidden?: boolean;
  /** Called once, when the start is given up. */
  onFail: (kind: LoadFailure) => void;
  /** Called when the wait turns slow, and again when something moves. */
  onSlow?: (slow: boolean) => void;
  stallMs?: number;
  lostMs?: number;
  slowMs?: number;
  now?: () => number;
}

export interface LoadWatch {
  readonly state: LoadWatchState;
  readonly failure: LoadFailure | null;
  /** Something real moved: a road slice, a download, a finished step or a drawn frame. */
  progress(): void;
  /** Time while the page is hidden never counts towards a stall or a lost context. */
  setHidden(hidden: boolean): void;
  /**
   * Waits for one preparation step. True once it finishes while the attempt is still live; false
   * if the attempt ended first or the step was rejected (which gives the start up).
   */
  wait(work: Promise<unknown>): Promise<boolean>;
  fail(kind: LoadFailure): void;
  /** The first frame is up: stop watching. */
  finish(): void;
  /** This attempt was replaced or left: stop watching without a failure. */
  cancel(): void;
}

/**
 * Watches one attempt at starting the cruise. Slow work is fine for as long as anything moves or
 * the context is merely busy; only a lost context that stays lost, a rejected step, or a long
 * silence on a shown page ends the attempt. One timer at a time, and none once the attempt ends.
 */
export function createLoadWatch(options: LoadWatchOptions): LoadWatch {
  const now = options.now ?? (() => performance.now());
  const stallMs = options.stallMs ?? LOAD_STALL_MS;
  const lostMs = options.lostMs ?? LOAD_LOST_MS;
  const slowMs = options.slowMs ?? LOAD_SLOW_MS;
  let state: LoadWatchState = "watching";
  let failure: LoadFailure | null = null;
  let hidden = Boolean(options.hidden);
  let idle = 0;
  let lostFor = 0;
  let last = now();
  let slow = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const enders = new Set<() => void>();

  const end = (next: LoadWatchState) => {
    state = next;
    clearTimeout(timer);
    timer = undefined;
    for (const e of [...enders]) e();
    enders.clear();
  };
  const step = () => {
    const t = now();
    const ms = Math.min(WATCH_STEP_MAX_MS, Math.max(0, t - last));
    last = t;
    return ms;
  };
  const poll = () => {
    timer = undefined;
    if (state !== "watching") return;
    const ms = step();
    if (!hidden) {
      idle += ms;
      lostFor = options.isLost() ? lostFor + ms : 0;
    }
    if (lostFor >= lostMs) return watch.fail("lost");
    if (idle >= stallMs) return watch.fail("stalled");
    if (!slow && idle >= slowMs) {
      slow = true;
      options.onSlow?.(true);
    }
    timer = setTimeout(poll, WATCH_POLL_MS);
  };

  const watch: LoadWatch = {
    get state() { return state; },
    get failure() { return failure; },
    progress() {
      if (state !== "watching") return;
      idle = 0;
      if (slow) {
        slow = false;
        options.onSlow?.(false);
      }
    },
    setHidden(next) {
      if (next === hidden || state !== "watching") return;
      if (next) idle += step();
      else {
        last = now();
        lostFor = 0;
      }
      hidden = next;
    },
    wait(work) {
      if (state !== "watching") return Promise.resolve(false);
      return new Promise<boolean>(resolve => {
        let settled = false;
        const abandon = () => {
          if (settled) return;
          settled = true;
          resolve(false);
        };
        enders.add(abandon);
        work.then(
          () => {
            if (settled) return;
            settled = true;
            enders.delete(abandon);
            const live = state === "watching";
            if (live) watch.progress();
            resolve(live);
          },
          (err: unknown) => {
            if (settled) return;
            settled = true;
            enders.delete(abandon);
            if (state === "watching") console.error(err);
            watch.fail("rejected");
            resolve(false);
          },
        );
      });
    },
    fail(kind) {
      if (state !== "watching") return;
      failure = kind;
      end("failed");
      options.onFail(kind);
    },
    finish() {
      if (state === "watching") end("done");
    },
    cancel() {
      if (state === "watching") end("cancelled");
    },
  };
  timer = setTimeout(poll, WATCH_POLL_MS);
  return watch;
}
