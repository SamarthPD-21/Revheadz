import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { TICKS_PER_S, driveRig, type Controls, type DriveRig, type RigOptions } from "./driveRig";

/**
 * How Cruise drives, recorded: every car, script and frame rate below is driven again and held
 * to tests/fixtures/drive-golden.json. After a change that is meant to alter the driving, record
 * it again with UPDATE_DRIVE_GOLDEN=1 npx vitest run tests/cruise-drive-golden.test.ts
 */
const FILE = path.join(__dirname, "fixtures", "drive-golden.json");
const UPDATE = process.env.UPDATE_DRIVE_GOLDEN === "1";
const RATES = [60, 90, 144] as const;

const MM = 1e-3, RAD = 1e-5, KMH = 1e-4;
/** One moment of a drive: what is kept, how closely it must match, and the decimals written down. */
const FIELDS = [
  { name: "x", tol: MM, places: 4 },
  { name: "z", tol: MM, places: 4 },
  { name: "height", tol: MM, places: 4 },
  { name: "s", tol: MM, places: 4 },
  { name: "yaw", tol: RAD, places: 6 },
  { name: "kmh", tol: KMH, places: 5 },
  { name: "tiltP", tol: RAD, places: 6 },
  { name: "tiltR", tol: RAD, places: 6 },
  { name: "pitch", tol: RAD, places: 6 },
  { name: "roll", tol: RAD, places: 6 },
  { name: "slide", tol: RAD, places: 6 },
] as const;

const FEEL = {
  /** Standstill to 100 km/h, s. */
  t100: { tol: 1e-5, places: 6 },
  /** From touching the brakes to standing still, m. */
  stopM: { tol: MM, places: 4 },
  /** Mean yaw rate over the last second, rad/s. */
  yawRate: { tol: RAD, places: 6 },
  /** The most the car travelled away from where it pointed, rad. */
  slip: { tol: RAD, places: 6 },
  /** The hardest the tyres slid, 0-1. */
  slide: { tol: RAD, places: 6 },
  /** Time with the wheels off the ground, s. */
  airS: { tol: 1e-5, places: 6 },
  /** The furthest from the middle of its lane, m. */
  laneM: { tol: MM, places: 4 },
  /** Share of the speed left half a second after first touching the rail. */
  kept: { tol: 1e-5, places: 6 },
} as const;
type Feel = Partial<Record<keyof typeof FEEL, number>>;

interface Script {
  /** Where, and how the car sets off. */
  from: Omit<RigOptions, "car" | "hz">;
  /** The tick each kept moment falls on; the last one ends the drive. */
  at: (car: string) => number[];
  /** The controls for a tick (1/6 s), knowing the speed as it starts. */
  drive: (tick: number, kmh: number, car: string) => Controls;
  /** What of its feel is kept. */
  feel: (keyof Feel)[];
  /** That the drive did what the script is there to show, knowing how many knocks the car took. */
  shows: (feel: Feel, rig: DriveRig, knocks: number) => void;
  cars: readonly string[];
}

const CARS = ["supra_mk4", "muscle_v8", "boxer4_rally", "ferrari_f2004", "panigale_v4", "hot_hatch"] as const;
type Car = (typeof CARS)[number];

/** Level and straight for 300 m, railed both sides. */
const STRAIGHT = { seed: 3, startS: 2380 };
/** The widest road there is, straight, with nothing beside it but grass. */
const OPEN = { seed: 4, startS: 12820 };
/** A level left-hander that holds a 230 m radius for 160 m. */
const BEND = { seed: 8, startS: 14580 };

/**
 * Out on the grass and heading away from the road, up a bank that eases off at the top: at
 * 140 km/h the wheels leave it after 0.7 s and are down again before 2 s, with open hillside after.
 */
const HILLTOP = { seed: 2, startS: 16800, lane: -45, turned: -0.6, kmh: 140 };

/** Seconds flat out: each car passes 100 km/h before they are up. */
const LAUNCH_S: Record<Car, number> = { supra_mk4: 7, muscle_v8: 10.5, boxer4_rally: 5, ferrari_f2004: 4, panigale_v4: 4.5, hot_hatch: 7 };
/** The lock that keeps each car on the bend at 80 km/h. */
const BEND_STEER: Record<Car, number> = { supra_mk4: -0.18, muscle_v8: -0.21, boxer4_rally: -0.195, ferrari_f2004: -0.15, panigale_v4: -0.105, hot_hatch: -0.22 };

/** The lock each way that carries each car across into the other lane. */
const FLICK_STEER: Partial<Record<Car, number>> = { supra_mk4: 0.65, panigale_v4: 0.4, hot_hatch: 0.8 };

const holding = (want: number, kmh: number) => Math.max(0, Math.min(1, 0.25 + (want - kmh) * 0.08));
/** Pick up speed, a flick each way, then hard on the brakes: a bit of everything on a poor surface. */
const slippery = (tick: number): Controls =>
  tick < 6 ? { throttle: 1 } : tick < 9 ? { throttle: 0.4, steer: 0.35 } : tick < 12 ? { throttle: 0.4, steer: -0.35 } : tick < 15 ? {} : { brake: 1 };

const SCRIPTS: Record<string, Script> = {
  launch: {
    from: STRAIGHT, cars: CARS, feel: ["t100", "slip"],
    at: (car) => [6, 12, LAUNCH_S[car as Car] * TICKS_PER_S],
    drive: () => ({ throttle: 1 }),
    shows: (feel) => expect(feel.t100).toBeGreaterThan(1.5),
  },
  stop: {
    from: { ...STRAIGHT, kmh: 100 }, cars: CARS, feel: ["stopM", "slip"],
    at: () => [6, 15, 36],
    drive: (tick) => (tick < 3 ? { throttle: 0.2 } : { brake: 1 }),
    shows: (feel, rig) => {
      expect(rig.sim.state.speedKmh).toBe(0);
      expect(feel.stopM).toBeGreaterThan(15);
    },
  },
  bend: {
    from: { ...BEND, kmh: 80 }, cars: CARS, feel: ["yawRate", "slip"],
    at: () => [6, 15, 30],
    drive: (_tick, kmh, car) => ({ throttle: holding(80, kmh), steer: BEND_STEER[car as Car] }),
    shows: (_feel, rig) => {
      expect(rig.state.footing!.road).toBe(true);
      expect(Math.abs(rig.sim.state.speedKmh - 80)).toBeLessThan(4);
    },
  },
  autopilot: {
    from: { seed: 8, startS: 14300, kmh: 100, holdKmh: 100, settings: { autopilot: true } }, cars: CARS, feel: ["laneM", "slip"],
    at: () => [60, 120, 180],
    drive: () => ({}),
    shows: (feel, rig) => {
      expect(rig.state.autoSteer).toBe(true);
      expect(feel.laneM).toBeLessThan(1.5);
    },
  },
  laneChange: {
    from: { ...STRAIGHT, lane: -1.9, kmh: 100 }, cars: ["supra_mk4", "panigale_v4", "hot_hatch"], feel: ["slip"],
    at: () => [3, 6, 15],
    drive: (tick, kmh, car) => ({ throttle: holding(100, kmh), steer: tick < 6 ? FLICK_STEER[car as Car]! * (tick < 3 ? 1 : -1) : 0 }),
    shows: (_feel, rig) => {
      expect(rig.state.footing!.road).toBe(true);
      expect(rig.state.footing!.d).toBeGreaterThan(0.5);
    },
  },
  handbrake: {
    from: { ...OPEN, kmh: 80 }, cars: ["muscle_v8", "boxer4_rally"], feel: ["slip", "slide"],
    at: () => [4, 9, 18],
    drive: (tick) => (tick < 3 ? { throttle: 0.3, steer: 0.7 } : tick < 9 ? { steer: 0.7, handbrake: true } : { throttle: 0.3 }),
    // (the tyres let go all the way, but the car hardly turns out of its path: slip stays under 3 degrees)
    shows: (feel) => expect(feel.slide).toBeGreaterThan(0.9),
  },
  rail: {
    from: { ...STRAIGHT, turned: 0.15, kmh: 90 }, cars: ["supra_mk4", "ferrari_f2004"], feel: ["kept", "slip"],
    at: () => [6, 9, 18],
    drive: () => ({ throttle: 0.2 }),
    shows: (feel) => {
      expect(feel.kept).toBeGreaterThan(0.5);
      expect(feel.kept).toBeLessThan(1);
    },
  },
  grass: {
    from: { ...OPEN, lane: 4, kmh: 90 }, cars: ["boxer4_rally", "hot_hatch"], feel: ["slip", "airS"],
    at: () => [9, 15, 30],
    drive: (tick) => (tick < 3 ? { throttle: 0.4, steer: 0.4 } : { throttle: 0.4 }),
    shows: (_feel, rig) => expect(rig.scene.surface.offRoad).toBe(true),
  },
  crest: {
    from: HILLTOP, cars: ["muscle_v8", "boxer4_rally"], feel: ["airS", "slip"],
    // (in the air for the first two, back on the ground for the last)
    at: () => [6, 9, 15],
    drive: () => ({ throttle: 1 }),
    shows: (feel, rig, knocks) => {
      expect(feel.airS).toBeGreaterThan(0.2);
      expect(knocks).toBe(0);
      expect(rig.state.airborne).toBe(false);
      expect(rig.sim.state.speedKmh).toBeGreaterThan(HILLTOP.kmh * 0.85);
    },
  },
  reverse: {
    from: STRAIGHT, cars: ["supra_mk4", "hot_hatch"], feel: ["slip"],
    at: () => [12, 21, 33],
    drive: (tick) => (tick < 12 ? { throttle: 0.6, reverse: tick === 0 } : tick < 21 ? { throttle: 0.2, steer: 0.4 } : { brake: 0.6 }),
    shows: (_feel, rig) => {
      expect(rig.sim.state.gear).toBe(-1);
      expect(rig.state.s).toBeLessThan(STRAIGHT.startS - 3);
    },
  },
  wet: {
    from: { ...STRAIGHT, kmh: 70, settings: { weather: "rain" } }, cars: ["muscle_v8", "ferrari_f2004"], feel: ["slip"],
    at: () => [6, 12, 24],
    drive: slippery,
    shows: (_feel, rig) => expect(rig.state.ground().name).toBe("Wet tarmac"),
  },
  winter: {
    from: { ...STRAIGHT, kmh: 70, settings: { season: "winter" } }, cars: ["supra_mk4", "boxer4_rally"], feel: ["slip"],
    at: () => [6, 12, 24],
    drive: slippery,
    shows: (_feel, rig) => expect(rig.state.ground().name).toBe("Packed snow / ice"),
  },
};

interface Drive {
  moments: number[][];
  feel: Feel;
}

/** Drives one case at one frame rate and takes down its moments and its feel. */
function drive(name: string, car: string, hz: number): Drive {
  const script = SCRIPTS[name];
  const rig = driveRig({ ...script.from, car, hz });
  const { state, sim } = rig;
  const at = script.at(car);
  const ticks = at[at.length - 1];
  const perTick = hz / TICKS_PER_S;
  const keep = new Set(at.map((tick) => tick * perTick));
  const moments: number[][] = [];
  const all = { t100: NaN, stopM: 0, yawRate: 0, slip: 0, slide: 0, airS: 0, laneM: 0, kept: NaN };
  let kmhWas = sim.state.speedKmh;
  let x = state.fx, z = state.fz;
  let hitAt = 0, hitKmh = 0, knocks = 0;

  rig.run(ticks, (tick) => script.drive(tick, sim.state.speedKmh, car), (frames, hit) => {
    const kmh = sim.state.speedKmh;
    if (Number.isNaN(all.t100) && kmh >= 100) all.t100 = (frames - (kmh - 100) / (kmh - kmhWas)) / hz;
    if (sim.input.brake > 0) all.stopM += Math.hypot(state.fx - x, state.fz - z);
    if (frames > ticks * perTick - hz) all.yawRate += state.motion.r / hz;
    if (Math.abs(kmh) > 10) all.slip = Math.max(all.slip, Math.atan2(Math.abs(state.motion.vy), Math.abs(kmh) / 3.6));
    all.slide = Math.max(all.slide, state.slide);
    if (state.airborne) all.airS += 1 / hz;
    all.laneM = Math.max(all.laneM, Math.abs(state.footing!.d - state.lane));
    if (hit) knocks++;
    if (hit && !hitAt) {
      hitAt = frames;
      hitKmh = kmh;
    }
    if (hitAt && frames === hitAt + hz / 2) all.kept = kmh / hitKmh;
    kmhWas = kmh;
    x = state.fx;
    z = state.fz;
    if (!keep.has(frames)) return;
    const p = state.carRoot.position;
    moments.push([p.x, p.z, p.y, state.s, state.yaw, kmh, state.tiltP, state.tiltR, state.pitch, state.roll, state.slide]);
  });

  const feel: Feel = {};
  for (const key of script.feel) feel[key] = all[key];
  script.shows(feel, rig, knocks);
  return { moments, feel };
}

const round = (v: number, places: number) => Number(v.toFixed(places));
/** A drive as it is written down: every moment at 60 Hz, only the last at the other rates. */
function written({ moments, feel }: Drive, hz: number): Drive {
  const kept = hz === 60 ? moments : moments.slice(-1);
  return {
    moments: kept.map((m) => m.map((v, i) => round(v, FIELDS[i].places))),
    feel: Object.fromEntries(Object.entries(feel).map(([k, v]) => [k, round(v, FEEL[k as keyof Feel].places)])),
  };
}

/** Everything about a drive that isn't as recorded. */
function differences(got: Drive, want: Drive, hz: number): string[] {
  const out: string[] = [];
  const check = (what: string, a: number | undefined, b: number | undefined, tol: number) => {
    if (a === undefined || b === undefined || !(Math.abs(a - b) <= tol)) out.push(`${what}: ${a}, recorded ${b}`);
  };
  const moments = hz === 60 ? got.moments : got.moments.slice(-1);
  if (moments.length !== want.moments.length) out.push(`${moments.length} moments, recorded ${want.moments.length}`);
  want.moments.forEach((m, n) => FIELDS.forEach((f, i) => check(`moment ${n + 1} ${f.name}`, moments[n]?.[i], m[i], f.tol)));
  for (const key of new Set([...Object.keys(got.feel), ...Object.keys(want.feel)]) as Set<keyof Feel>) check(key, got.feel[key], want.feel[key], FEEL[key].tol);
  return out;
}

const CASES = Object.entries(SCRIPTS).flatMap(([name, script]) => script.cars.map((car) => ({ name, car })));
const keyOf = (name: string, car: string, hz: number) => `${car} ${name} ${hz}`;
const recorded: Record<string, Drive> = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")).drives : {};
const driven = new Map<string, Drive>();

/** One drive to a line, so a change shows up as the drives it touched. */
function recording(): string {
  const lines = CASES.flatMap(({ name, car }) => RATES.map((hz) => {
    const key = keyOf(name, car, hz);
    return `${JSON.stringify(key)}:${JSON.stringify(written(driven.get(key)!, hz))}`;
  }));
  return `{"fields":${JSON.stringify(FIELDS.map((f) => f.name))},"drives":{\n${lines.join(",\n")}\n}}\n`;
}

describe("cruise drive recording", () => {
  for (const { name, car } of CASES) {
    it(`${name}: ${car}`, () => {
      for (const hz of RATES) {
        const key = keyOf(name, car, hz);
        const got = drive(name, car, hz);
        driven.set(key, got);
        if (UPDATE) continue;
        expect(recorded[key], `${key} has not been recorded`).toBeDefined();
        expect(differences(got, recorded[key], hz), key).toEqual([]);
      }
    }, 60_000);
  }

  it("drives the same way every time", () => {
    for (const [name, car] of [["crest", "boxer4_rally"], ["rail", "supra_mk4"], ["winter", "supra_mk4"]]) {
      for (const hz of RATES) expect(drive(name, car, hz)).toEqual(drive(name, car, hz));
    }
  }, 60_000);

  it("has a small recording of exactly these drives", () => {
    if (UPDATE) {
      expect(driven.size, "record every drive together").toBe(CASES.length * RATES.length);
      mkdirSync(path.dirname(FILE), { recursive: true });
      writeFileSync(FILE, recording());
    }
    const text = readFileSync(FILE, "utf8");
    expect(Buffer.byteLength(text)).toBeLessThan(40 * 1024);
    expect(Object.keys(JSON.parse(text).drives)).toEqual(CASES.flatMap(({ name, car }) => RATES.map((hz) => keyOf(name, car, hz))));
  });

  // for information: how much the frame rate alone changes a drive
  afterAll(() => {
    const rows = CASES.flatMap(({ name, car }) => {
      const [base, ...others] = RATES.map((hz) => driven.get(keyOf(name, car, hz)));
      if (!base || others.some((d) => !d)) return [];
      const end = (d: Drive) => d.moments[d.moments.length - 1];
      const cells = others.map((d) => {
        const a = end(base), b = end(d!);
        const feel = SCRIPTS[name].feel.map((k) => `${k} ${(d!.feel[k]! - base.feel[k]!).toFixed(4)}`).join(", ");
        return `${Math.hypot(b[0] - a[0], b[1] - a[1]).toFixed(3)} m, ${(b[5] - a[5]).toFixed(3)} km/h, ${(b[4] - a[4]).toFixed(4)} rad, ${feel}`;
      });
      return [`${`${name} ${car}`.padEnd(26)} 90 Hz: ${cells[0]}\n${"".padEnd(25)} 144 Hz: ${cells[1]}`];
    });
    if (rows.length) console.log(`Where each drive ends, against 60 Hz (distance apart, speed, heading, feel):\n${rows.join("\n")}`);
  });
});
