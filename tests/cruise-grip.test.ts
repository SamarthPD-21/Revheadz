import { describe, expect, it } from "vitest";
import { gripUnder, groundUnder, type GripConditions, type Ground } from "../lib/cruise/grip";
import type { Footing } from "../lib/cruise/ground";
import { chassisOf } from "../lib/cruise/handling";
import { loadConfig } from "./helpers";
import { sceneStub } from "./sceneStub";

const chassis = { ...chassisOf(loadConfig("supra_mk4"), 4.5), tyre: 1.1, offRoad: 0.7 };
/** What tyres this good off the road make of loose ground. */
const LOOSE = 0.805;
const DRY: GripConditions = { wet: 0, lightWet: 0, winter: false, snowCover: 0 };
const WET: GripConditions = { ...DRY, wet: 1, lightWet: 1 };
const WINTER: GripConditions = { ...DRY, winter: true };
/** The middle of a puddle, and a place that never has one. */
const PUDDLE = [3.867, 5.067] as const;
const DRAINED = [0, 0] as const;

const on = (over: Partial<Footing> = {}): Footing => ({ y: 0, road: true, s: 0, d: 0, dry: 0.2, depth: 0, ...over });
const blank = (): Ground => ({ name: "", mu: NaN, loose: false });

function under(footing: Footing | null, conditions = DRY, [x, z]: readonly [number, number] = DRAINED, { airborne = false, heave = 0, speed = 0 } = {}) {
  const ground = groundUnder(footing, chassis, x, z, conditions, blank());
  return { ...ground, grip: gripUnder(ground, footing, chassis, x, z, conditions, airborne, heave, speed) };
}

describe("Cruise grip", () => {
  // (the icy patches are a third of the way in at the origin: smoothstep(1/3) = 7/27)
  const packed = 0.28 + 0.16 * 0.7 + 0.1 * (7 / 27);
  it.each<[string, Footing | null, GripConditions, number, boolean, number]>([
    ["Tarmac", null, WINTER, 1, false, 1.1],
    ["Tarmac", on(), DRY, 1, false, 1.1],
    ["Wet tarmac", on(), WET, 1, false, 1.1 * 0.84],
    ["Dirt", on({ road: false, dry: 0.7 }), DRY, 0.55, true, 0.55 * LOOSE],
    ["Dirt", on({ road: false, dry: 0.7 }), WET, 0.55, true, 0.55 * LOOSE * 0.75],
    ["Grass", on({ road: false }), DRY, 0.62, true, 0.62 * LOOSE],
    ["Grass", on({ road: false, dry: 0.6 }), DRY, 0.58, true, 0.58 * LOOSE],
    ["Water", on({ road: false, depth: 0.4 }), DRY, 0.35, true, 0.35 * LOOSE * 0.96],
    ["Water", on({ depth: 0.4 }), WINTER, 0.35, true, 0.35 * LOOSE],
    ["Packed snow / ice", on(), WINTER, packed, false, packed * 1.1],
    ["Loose snow", on({ road: false }), WINTER, 0.464, true, 0.464 * LOOSE],
    ["Loose snow", on({ road: false }), { ...WINTER, snowCover: 0.18 }, 0.464 * 0.937, true, 0.464 * 0.937 * LOOSE],
  ])("%s (case %#)", (name, footing, conditions, mu, loose, grip) => {
    const at = under(footing, conditions);
    expect(at.name).toBe(name);
    expect(at.mu).toBeCloseTo(mu, 10);
    expect(at.loose).toBe(loose);
    expect(at.grip).toBeCloseTo(grip, 10);
  });

  it("calls shallow water by the ground beneath it", () => {
    expect(under(on({ road: false, depth: 0.05 })).name).toBe("Grass");
    expect(under(on({ road: false, depth: 0.051 })).name).toBe("Water");
  });

  it("takes the name from how wet the road looks and the grip from how wet it is", () => {
    const looks = under(on(), { ...DRY, lightWet: 0.06 });
    expect(looks.name).toBe("Wet tarmac");
    expect(looks.grip).toBeCloseTo(1.1, 10);
    const is = under(on(), { ...WET, lightWet: 0.05 });
    expect(is.name).toBe("Tarmac");
    expect(is.grip).toBeCloseTo(1.1 * 0.84, 10);
  });

  it("loses a tenth more in a puddle, on a wet road only", () => {
    expect(under(on(), WET, PUDDLE).grip).toBeCloseTo(1.1 * 0.84 * 0.9, 10);
    expect(under(on(), DRY, PUDDLE).grip).toBeCloseTo(1.1, 10);
    const grass = on({ road: false });
    expect(under(grass, WET, PUDDLE).grip).toBe(under(grass, WET, DRAINED).grip);
  });

  it("has next to nothing in the air, whatever is below", () => {
    for (const footing of [null, on(), on({ road: false }), on({ depth: 1 })]) {
      for (const conditions of [DRY, WET, WINTER]) expect(under(footing, conditions, PUDDLE, { airborne: true, heave: 3, speed: 40 }).grip).toBe(0.02);
    }
  });

  it("loses up to 12% over a sharp bump at speed, either way the body moves", () => {
    for (const heave of [-2, 2]) {
      expect(under(on(), DRY, DRAINED, { heave, speed: 30 }).grip).toBeCloseTo(1.1 * 0.88, 10);
      expect(under(on(), DRY, DRAINED, { heave, speed: 6 }).grip).toBeCloseTo(1.1 * 0.94, 10);
      expect(under(on(), DRY, DRAINED, { heave, speed: 0 }).grip).toBeCloseTo(1.1, 10);
    }
    expect(under(on(), DRY, DRAINED, { heave: 0.5, speed: 30 }).grip).toBeCloseTo(1.1 * 0.91, 10);
  });

  it("writes every surface over the last one in the same object", () => {
    const out = blank();
    for (const [footing, conditions] of [[on({ depth: 1 }), DRY], [null, DRY], [on({ road: false }), WINTER], [on(), WET]] as const) {
      expect(groundUnder(footing, chassis, 0, 0, conditions, out)).toBe(out);
      expect(out).toEqual(groundUnder(footing, chassis, 0, 0, conditions, blank()));
    }
  });

  it("is what the scene reads out, from its own weather, light and season", () => {
    const { scene, state } = sceneStub({ chassis, footing: on(), fx: PUDDLE[0], fz: PUDDLE[1], atmo: { light: { wet: 0 } } });
    const reads = (name: string, factor: number) => {
      expect(scene.gripInfo.name).toBe(name);
      expect(scene.gripInfo.factor).toBeCloseTo(factor, 10);
    };
    reads("Tarmac", 1.1);
    const dry = { traction: scene.traction, brakeGrip: scene.brakeGrip };
    state.atmo.light.wet = 1;
    reads("Wet tarmac", 1.1);
    state.weather.wet = 1;
    reads("Wet tarmac", 1.1 * 0.84 * 0.9);
    expect(scene.traction / dry.traction).toBeCloseTo(0.84 * 0.9, 10);
    expect(scene.brakeGrip / dry.brakeGrip).toBeCloseTo(0.84 * 0.9, 10);
    state.weather.wet = 0;
    state.season = "winter";
    state.snowCover = 0.18;
    state.footing = on({ road: false });
    reads("Loose snow", 0.464 * 0.937 * LOOSE);
    state.airborne = true;
    reads("Loose snow", 0.02);
  });
});
