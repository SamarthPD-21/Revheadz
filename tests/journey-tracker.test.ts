import { describe, expect, it, vi } from "vitest";
import { FrameTimings } from "../components/cruise/frameTimings";
import { migrateJourney, type Journey } from "../lib/cruise/journey";
import { ADVICE_MS, JourneyTracker, type JourneyFrame } from "../lib/cruise/journeyTracker";
import { JourneyAnnouncements, type Landmark } from "../lib/cruise/landmarks";

const lake: Landmark = { id: "42:1", s: 2000, kind: "Lake", name: "Lac de Avel", elevation: 4, x: 0, z: 0, heading: 0 };
const LAKE = "Lake · Lac de Avel";
const TEN_KM = "10 km of open road · Journey milestone";
const reward = (name: string) => `${name} · A new HUD colour in Journey`;

function setup(journey: Journey = migrateJourney(null)) {
  /** Everything the queue was asked to do, in order. */
  const calls: unknown[][] = [];
  const bendAhead = vi.fn<(ahead: number) => { curvature: number; at: number }[]>(() => []);
  const timings = new FrameTimings();
  timings.enabled = true;
  const tracker = new JourneyTracker({
    journey, carId: "coupe", carName: "Coupe", bendAhead, timings,
    announcements: {
      enqueue: (text, discovery) => { calls.push(["enqueue", text, Boolean(discovery)]); },
      update: (now, suppressed) => { calls.push(["update", now, suppressed]); },
    },
  });
  const frame = (over: Partial<JourneyFrame> = {}): JourneyFrame => ({
    now: 1000, dt: 1 / 60, paused: false, reverse: false, speedKmh: 72, steer: 0, smooth: true, impact: false,
    onRoad: true, previousS: 100, s: 101, landmarks: [lake], suppressed: false, ...over,
  });
  const texts = () => calls.filter(([kind]) => kind === "enqueue").map(([, text]) => text);
  return { tracker, journey, calls, bendAhead, timings, frame, texts };
}

const passing = { previousS: 1999, s: 2001 };

describe("a drive's distance", () => {
  it("starts a car it hasn't seen at nothing and adds to both the car and the drive", () => {
    const { tracker, journey } = setup();
    expect(journey.cars).toEqual({ coupe: 0 });
    tracker.advance(72, 50);
    expect(journey.cars.coupe).toBeCloseTo(1);
    expect(tracker.drive).toMatchObject({ car: "Coupe", metres: 1000, seconds: 50, topKmh: 72 });
  });
});

describe("milestones and rewards", () => {
  it("announces a milestone once, counting every car", () => {
    const { tracker, frame, texts } = setup(migrateJourney(null, { coupe: 4, hatch: 5.99 }));
    expect(tracker.step(frame())).toBe(false);
    tracker.advance(72, 1);
    expect(tracker.step(frame())).toBe(true);
    tracker.advance(72, 1);
    expect(tracker.step(frame())).toBe(false);
    expect(texts()).toEqual([TEN_KM]);
  });

  it("names only the furthest of several milestones, with its thousands marked", () => {
    const { tracker, frame, texts } = setup();
    tracker.advance(3600, 1001);
    expect(tracker.step(frame())).toBe(true);
    expect(texts()).toEqual(["1,000 km of open road · Journey milestone"]);
  });

  it("unlocks each colour once as the flow lasts, and keeps the best flow", () => {
    const { tracker, journey, frame, texts } = setup();
    const at: number[] = [];
    for (let i = 1; i <= 3050; i++) if (tracker.step(frame({ now: i * 100, dt: 0.1 }))) at.push(Math.round(i / 10));
    expect(texts()).toEqual([reward("Sage"), reward("Golden hour"), reward("Glacier")]);
    expect(at).toEqual([60, 180, 300]);
    expect(journey.bestFlow).toBe(tracker.flow.best);
    expect(tracker.drive.bestFlow).toBe(tracker.flow.best);
  });

  it("doesn't give again what an earlier drive earned", () => {
    const { tracker, frame, texts } = setup(migrateJourney({ bestFlow: 200, cars: { coupe: 12 } }));
    tracker.flow.best = 190;
    expect(tracker.step(frame())).toBe(false);
    tracker.flow.best = 300;
    expect(tracker.step(frame())).toBe(true);
    expect(texts()).toEqual([reward("Glacier")]);
  });
});

describe("the order of announcements", () => {
  it("queues a place before the queue moves on, then the milestone, then the colours", () => {
    const { tracker, frame, calls } = setup(migrateJourney(null, { coupe: 9.99 }));
    tracker.advance(72, 1);
    tracker.flow.best = 181;
    expect(tracker.step(frame(passing))).toBe(true);
    expect(calls).toEqual([
      ["enqueue", LAKE, true],
      ["update", 1000, false],
      ["enqueue", TEN_KM, false],
      ["enqueue", reward("Sage"), false],
      ["enqueue", reward("Golden hour"), false],
    ]);
  });

  it("shows a place on the frame it is passed, and a milestone on the next", () => {
    const shown: (string | null)[] = [];
    const announcements = new JourneyAnnouncements((text) => shown.push(text));
    const base = setup();
    const start = (journey: Journey) => new JourneyTracker({ journey, carId: "coupe", carName: "Coupe", announcements, bendAhead: () => [], timings: base.timings });
    start(migrateJourney(null)).step(base.frame(passing));
    expect(shown).toEqual([LAKE]);
    announcements.reset();
    shown.length = 0;
    const tracker = start(migrateJourney(null, { coupe: 9.99 }));
    tracker.advance(72, 1);
    tracker.step(base.frame());
    expect(shown).toEqual([]);
    tracker.step(base.frame({ now: 1016 }));
    expect(shown).toEqual([TEN_KM]);
  });
});

describe("places", () => {
  it("counts a discovery once, and a known place only towards the drive", () => {
    const { tracker, journey, frame, texts, timings } = setup();
    expect(tracker.step(frame(passing))).toBe(true);
    expect(tracker.step(frame(passing))).toBe(false);
    expect(texts()).toEqual([LAKE]);
    expect(journey.places).toEqual({ "42:1": LAKE });
    expect(tracker.drive.places).toEqual([LAKE]);
    expect(timings.samples.journey.count).toBe(2);
    const later = setup(journey);
    expect(later.tracker.step(later.frame(passing))).toBe(false);
    expect(later.texts()).toEqual([]);
    expect(later.tracker.drive.placeIds).toEqual(["42:1"]);
  });

  it("finds nothing off the road or in reverse", () => {
    const { tracker, journey, frame } = setup();
    expect(tracker.step(frame({ ...passing, onRoad: false }))).toBe(false);
    expect(tracker.step(frame({ ...passing, reverse: true }))).toBe(false);
    expect(journey.places).toEqual({});
  });
});

describe("the advised speed", () => {
  it("is worked out at most every 200 ms, up to 100 km/h, from the bends within 260 m", () => {
    const { tracker, frame, bendAhead } = setup();
    expect(tracker.advice).toBe(100);
    tracker.step(frame());
    expect(tracker.advice).toBeCloseTo(100);
    expect(bendAhead.mock.calls).toEqual([[260]]);
    bendAhead.mockReturnValue([{ curvature: 0.05, at: 0 }]);
    tracker.step(frame({ now: 1000 + ADVICE_MS }));
    expect(tracker.advice).toBeCloseTo(100);
    tracker.step(frame({ now: 1001 + ADVICE_MS }));
    expect(tracker.advice).toBeLessThan(50);
    expect(bendAhead).toHaveBeenCalledTimes(2);
  });

  it("holds the flow back when the car is past it, not steered by the driver, or knocked", () => {
    for (const over of [{ speedKmh: 130 }, { smooth: false }, { impact: true }]) {
      const { tracker, frame } = setup();
      for (let i = 0; i < 100; i++) tracker.step(frame({ now: i * 16, ...over }));
      expect(tracker.flow.best).toBe(0);
    }
  });
});

it("changes nothing while paused, except to let the announcements move on", () => {
  const { tracker, journey, calls, bendAhead, frame, timings } = setup(migrateJourney(null, { coupe: 9.99 }));
  for (let i = 0; i < 60; i++) tracker.step(frame());
  // waiting to be announced the moment driving goes on
  tracker.advance(72, 1);
  calls.length = 0;
  bendAhead.mockClear();
  const samples = timings.samples.journey.count;
  const state = () => JSON.stringify([journey, tracker.drive, tracker.flow, tracker.advice]);
  const before = state();
  for (let i = 0; i < 100; i++) {
    expect(tracker.step(frame({ now: 5000 + i * 16, dt: 0, paused: true, suppressed: true, speedKmh: 0, impact: true, ...passing }))).toBe(false);
  }
  expect(state()).toBe(before);
  expect(bendAhead).not.toHaveBeenCalled();
  expect(timings.samples.journey.count).toBe(samples);
  expect(calls).toHaveLength(100);
  expect(calls[0]).toEqual(["update", 5000, true]);
  expect(calls.every(([kind]) => kind === "update")).toBe(true);
  expect(tracker.step(frame({ now: 7000 }))).toBe(true);
  expect(calls.at(-1)).toEqual(["enqueue", TEN_KM, false]);
});
