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

export async function finishWarmup(work: Promise<unknown>, unavailable: () => boolean, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const fallback = new Promise<void>(resolve => {
      const check = () => {
        if (unavailable()) resolve();
        else timer = setTimeout(check, timeoutMs);
      };
      timer = setTimeout(check, timeoutMs);
    });
    await Promise.race([work, fallback]);
  } finally {
    clearTimeout(timer);
  }
}
