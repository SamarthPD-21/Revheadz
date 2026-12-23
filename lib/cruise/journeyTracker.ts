import { safeSpeedKmh } from "./autopilot";
import { ACCENTS, Flow, advanceJourney, crossedMilestone, newDrive, totalKm, type Drive, type Journey } from "./journey";
import { passLandmarks, type JourneyAnnouncements, type Landmark } from "./landmarks";

/** The advised speed is worked out again at most this often. */
export const ADVICE_MS = 200;
/** How far ahead the advice looks for bends, m, and the most it ever advises, km/h. */
const ADVICE_AHEAD_M = 260;
const ADVICE_MAX_KMH = 100;

/** One drawn frame, as the journey sees it. Reused by the caller: nothing here is kept. */
export interface JourneyFrame {
  now: number;
  /** Seconds driven this frame. */
  dt: number;
  paused: boolean;
  reverse: boolean;
  /** After any knock this frame. */
  speedKmh: number;
  steer: number;
  /** The driver is steering and the car is running cleanly, so the flow can grow. */
  smooth: boolean;
  impact: boolean;
  onRoad: boolean;
  /** Where along the road the car was a frame ago, and is now, m. */
  previousS: number;
  s: number;
  landmarks: readonly Landmark[];
  /** Announcements are held back for now. */
  suppressed: boolean;
}

export interface JourneyTrackerOptions {
  /** Kept up to date as the drive goes on. */
  journey: Journey;
  carId: string;
  carName: string;
  announcements: Pick<JourneyAnnouncements, "enqueue" | "update">;
  bendAhead: (ahead: number) => { curvature: number; at: number }[];
  timings: { start(): number; end(name: "journey", start: number): void };
}

/** One drive's progress in the journey: its distance, flow, places passed, milestones and rewards. */
export class JourneyTracker {
  readonly drive: Drive;
  readonly flow = new Flow();
  private adviceKmh = ADVICE_MAX_KMH;
  private lastAdvice = -Infinity;
  private readonly initialKm: number;
  private previousKm: number;
  private rewardLevel: number;

  constructor(private readonly options: JourneyTrackerOptions) {
    const { journey, carId, carName } = options;
    journey.cars[carId] ??= 0;
    this.drive = newDrive(carName);
    this.initialKm = this.previousKm = totalKm(journey);
    this.rewardLevel = ACCENTS.filter((a) => journey.bestFlow >= a.seconds).length;
  }

  /** A comfortable speed for the road ahead, km/h. */
  get advice(): number { return this.adviceKmh; }

  /** Counts the distance of a driven frame, at the speed the car had before any knock it takes. */
  advance(speedKmh: number, dt: number): void {
    advanceJourney(this.options.journey, this.drive, this.options.carId, speedKmh, dt);
  }

  /**
   * Follows a drawn frame, and returns true when something was earned. The announcements move on
   * in the middle: a place found can show on this very frame, a milestone or reward from the next.
   * While paused they still move on, and nothing else does.
   */
  step(frame: JourneyFrame): boolean {
    const { announcements } = this.options;
    if (frame.paused) {
      announcements.update(frame.now, frame.suppressed);
      return false;
    }
    const found = this.follow(frame);
    announcements.update(frame.now, frame.suppressed);
    return this.reward() || found;
  }

  private follow(frame: JourneyFrame): boolean {
    const { journey, announcements, bendAhead, timings } = this.options;
    const { drive, flow } = this;
    if (frame.now - this.lastAdvice > ADVICE_MS) {
      this.adviceKmh = safeSpeedKmh(bendAhead(ADVICE_AHEAD_M), ADVICE_MAX_KMH);
      this.lastAdvice = frame.now;
    }
    flow.step(frame.dt, frame.speedKmh, this.adviceKmh, frame.steer, frame.smooth, frame.impact);
    drive.bestFlow = flow.best;
    const at = timings.start();
    const discovery = passLandmarks(journey, drive, frame.landmarks, frame.previousS, frame.s, frame.onRoad, frame.reverse);
    if (discovery) announcements.enqueue(journey.places[discovery.id], true);
    timings.end("journey", at);
    return discovery !== null;
  }

  private reward(): boolean {
    const { journey, announcements } = this.options;
    let earned = false;
    const km = this.initialKm + this.drive.metres / 1000;
    const milestone = crossedMilestone(this.previousKm, km);
    this.previousKm = km;
    if (milestone) {
      announcements.enqueue(`${milestone.toLocaleString("en-US")} km of open road · Journey milestone`);
      earned = true;
    }
    while (this.rewardLevel < ACCENTS.length && this.flow.best >= ACCENTS[this.rewardLevel].seconds) {
      announcements.enqueue(`${ACCENTS[this.rewardLevel].name} · A new HUD colour in Journey`);
      this.rewardLevel++;
      earned = true;
    }
    journey.bestFlow = Math.max(journey.bestFlow, this.drive.bestFlow);
    return earned;
  }
}
