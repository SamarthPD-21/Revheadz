/**
 * What the cruise loading screen shows: the road being laid, the car's model downloading and its
 * engine sounds downloading, each 0 to 1, rolled into one bar and a line saying what it's on.
 */
export interface LoadParts {
  road: number;
  /** 1 once the model is in, failed, or there's no model to wait for. */
  model: number;
  sound: number;
}

export interface LoadView {
  /** 0 to 1, never going backwards for the same parts. */
  share: number;
  stage: string;
}

/** The road is most of the wait on a phone; the model is the biggest download. */
const WEIGHTS = { road: 0.5, model: 0.35, sound: 0.15 } as const;

const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

export function loadView(p: LoadParts): LoadView {
  const road = clamp01(p.road);
  const model = clamp01(p.model);
  const sound = clamp01(p.sound);
  const share = road * WEIGHTS.road + model * WEIGHTS.model + sound * WEIGHTS.sound;
  const stage = road < 1 ? "Laying the road" : model < 1 ? "Bringing the car out" : sound < 1 ? "Loading the engine sounds" : "Almost ready";
  return { share, stage };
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
