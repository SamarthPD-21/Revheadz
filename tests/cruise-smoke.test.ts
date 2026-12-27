import { describe, expect, it } from "vitest";
import { Color, DirectionalLight, HemisphereLight, InstancedBufferGeometry, ShaderMaterial, Vector3 } from "three";
import { ExhaustSmoke } from "../components/cruise/effects";
import { SMOKE_CAPACITY, SMOKE_TIERS, Smoke, smokeAlpha, tyreSmokeAmount, tyreSmokeLook, tyreSmokeRate, type TyreState } from "../components/cruise/smoke";
import { chassisOf, stepHandling, type Motion } from "../lib/cruise/handling";
import { loadConfig } from "./helpers";

const rolling: TyreState = { slide: 0, spin: 0, locked: false, handbrake: false, brake: 0, speed: 25 };
const rear = { front: false, driven: true };
const front = { front: true, driven: false };
const white = new Color(1, 1, 1);

const attribute = (smoke: Smoke, name: string) => (smoke.mesh.geometry as InstancedBufferGeometry).getAttribute(name);
const drawn = (smoke: Smoke) => (smoke.mesh.geometry as InstancedBufferGeometry).instanceCount;
const puff = (smoke: Smoke, life = 1, x = 0) => smoke.emit(x, 1, 0, 0, 0, 0, life, 1, 0.5, white, 0, 0, 0);

describe("tyre smoke thresholds", () => {
  it("stays away while the tyres grip", () => {
    expect(tyreSmokeAmount(rear, rolling)).toBe(0);
    expect(tyreSmokeAmount(rear, { ...rolling, slide: 0.3, spin: 0.2 })).toBe(0);
  });

  it("comes from a spinning driven wheel, even standing still", () => {
    const burnout = { ...rolling, speed: 0, spin: 0.9 };
    expect(tyreSmokeAmount(rear, burnout)).toBeGreaterThan(0.8);
    expect(tyreSmokeAmount(front, burnout)).toBe(0);
    expect(tyreSmokeAmount(rear, { ...burnout, spin: 0.5 })).toBeLessThan(tyreSmokeAmount(rear, burnout));
  });

  it("comes from the rears in a drift, and only from the fronts in a hard slide", () => {
    const drift = { ...rolling, slide: 0.6 };
    expect(tyreSmokeAmount(rear, drift)).toBeGreaterThan(0);
    expect(tyreSmokeAmount(front, drift)).toBe(0);
    expect(tyreSmokeAmount(front, { ...rolling, slide: 1 })).toBeGreaterThan(0);
  });

  it("comes from the wheels the brakes have locked", () => {
    const locked = { ...rolling, locked: true, brake: 1 };
    expect(tyreSmokeAmount(front, locked)).toBeGreaterThan(0.5);
    expect(tyreSmokeAmount(rear, locked)).toBeGreaterThan(0.5);
    const handbrake = { ...rolling, locked: true, handbrake: true };
    expect(tyreSmokeAmount(front, handbrake)).toBe(0);
    expect(tyreSmokeAmount(rear, handbrake)).toBeGreaterThan(0.5);
    expect(tyreSmokeAmount(rear, { ...locked, speed: 0.5 })).toBe(0);
  });

  it("pours out faster with more slip and more speed", () => {
    expect(tyreSmokeRate(0, 50)).toBe(0);
    expect(tyreSmokeRate(1, 10)).toBeGreaterThan(tyreSmokeRate(0.4, 10));
    expect(tyreSmokeRate(1, 30)).toBeGreaterThan(tyreSmokeRate(1, 10));
  });
});

describe("wet and dry smoke", () => {
  it("is thick and white on a dry road, a thinner blue-grey spray on a wet one", () => {
    const dry = tyreSmokeLook(0, { color: new Color(), opacity: 0, size: 0, life: 0 });
    const wet = tyreSmokeLook(1, { color: new Color(), opacity: 0, size: 0, life: 0 });
    expect(dry.color.r).toBeGreaterThan(wet.color.r);
    expect(wet.color.b).toBeGreaterThan(wet.color.r);
    expect(wet.opacity).toBeLessThan(dry.opacity);
    expect(wet.size).toBeLessThan(dry.size);
    expect(wet.life).toBeLessThan(dry.life);
  });
});

describe("smoke pool", () => {
  it("never holds more than the tier allows and reuses the oldest slot", () => {
    const smoke = new Smoke();
    const centre = attribute(smoke, "iCentre");
    smoke.setTier("low");
    for (let i = 0; i < SMOKE_CAPACITY * 2; i++) puff(smoke, 5, i);
    smoke.update(0.01, 0, 0);
    expect(drawn(smoke)).toBe(SMOKE_TIERS.low.capacity);
    expect(attribute(smoke, "iCentre")).toBe(centre);
    expect(centre.count).toBe(SMOKE_CAPACITY);
    const xs = Array.from({ length: drawn(smoke) }, (_, i) => Math.round(centre.getX(i)));
    expect(Math.min(...xs)).toBe(SMOKE_CAPACITY * 2 - SMOKE_TIERS.low.capacity);
    smoke.dispose();
  });

  it("frees a puff when its life is up", () => {
    const smoke = new Smoke();
    puff(smoke, 0.2);
    puff(smoke, 1);
    smoke.update(0.1, 0, 0);
    expect(drawn(smoke)).toBe(2);
    smoke.update(0.2, 0, 0);
    expect(drawn(smoke)).toBe(1);
    smoke.update(1, 0, 0);
    expect(drawn(smoke)).toBe(0);
    smoke.dispose();
  });

  it("fades in, then out to nothing", () => {
    expect(smokeAlpha(0, 1)).toBe(0);
    expect(smokeAlpha(0.2, 1)).toBeGreaterThan(smokeAlpha(0.6, 1));
    expect(smokeAlpha(0.6, 1)).toBeGreaterThan(smokeAlpha(0.95, 1));
    expect(smokeAlpha(1, 1)).toBe(0);
  });

  it("grows, rises and drifts with the wind", () => {
    const smoke = new Smoke();
    puff(smoke, 3);
    smoke.update(0.1, 2, 0);
    const centre = attribute(smoke, "iCentre");
    const data = attribute(smoke, "iData");
    const [x, y, size] = [centre.getX(0), centre.getY(0), data.getX(0)];
    for (let i = 0; i < 10; i++) smoke.update(0.1, 2, 0);
    expect(centre.getX(0)).toBeGreaterThan(x);
    expect(centre.getY(0)).toBeGreaterThan(y);
    expect(data.getX(0)).toBeGreaterThan(size);
    smoke.dispose();
  });

  it("keeps the ground under a drifting puff on a slope", () => {
    const smoke = new Smoke();
    smoke.emit(0, 1, 0, 10, 0, 0, 3, 1, 0.5, white, 0, 0.1, 0);
    smoke.update(0.5, 0, 0);
    expect(attribute(smoke, "iData").getW(0)).toBeCloseTo(attribute(smoke, "iCentre").getX(0) * 0.1, 4);
    smoke.dispose();
  });
});

describe("smoke by graphics tier", () => {
  it("gives Low few puffs, Medium more, High and Ultra the lot with soft edges and lamps", () => {
    expect(SMOKE_TIERS.low.capacity).toBeLessThan(SMOKE_TIERS.medium.capacity);
    expect(SMOKE_TIERS.medium.capacity).toBeLessThan(SMOKE_TIERS.high.capacity);
    expect(SMOKE_TIERS.high.capacity).toBe(SMOKE_CAPACITY);
    expect(SMOKE_TIERS.ultra.capacity).toBe(SMOKE_CAPACITY);
    const smoke = new Smoke();
    const uniforms = (smoke.mesh.material as ShaderMaterial).uniforms;
    const sun = new DirectionalLight(0xffffff, 3);
    sun.position.set(0, 1, 0);
    const hemi = new HemisphereLight(0xbfd6ff, 0x222222, 1);
    for (const [tier, soft] of [["low", 0], ["medium", 0], ["high", 1], ["ultra", 1]] as const) {
      smoke.setTier(tier);
      smoke.light(sun, hemi);
      smoke.lamps(new Vector3(), new Vector3(1, 0, 0), white, 1);
      expect(uniforms.uSoft.value, tier).toBe(soft);
      expect(uniforms.uLampPower.value, tier).toBe(soft);
    }
    smoke.dispose();
  });

  it("darkens at night", () => {
    const smoke = new Smoke();
    const ambient = (smoke.mesh.material as ShaderMaterial).uniforms.uLight.value as Color;
    const sun = new DirectionalLight(0xffffff, 3.4);
    sun.position.set(0, 1, 0);
    smoke.light(sun, new HemisphereLight(0xbfd6ff, 0x222222, 0.7));
    const day = ambient.r;
    sun.intensity = 0;
    smoke.light(sun, new HemisphereLight(0x223355, 0x111111, 0.3));
    expect(ambient.r).toBeLessThan(day * 0.3);
    smoke.dispose();
  });
});

describe("exhaust smoke", () => {
  const idle = { ignition: true, throttle: 0, gear: 1 };
  const run = (smoke: ExhaustSmoke, seconds: number, state = idle) => {
    let puffs = 0;
    for (let i = 0; i < Math.round(seconds * 60); i++) puffs += smoke.update(1 / 60, state);
    return puffs;
  };
  const warm = () => {
    const smoke = new ExhaustSmoke();
    run(smoke, 12);
    return smoke;
  };

  it("hazes after a cold start, then clears", () => {
    const smoke = new ExhaustSmoke();
    expect(run(smoke, 1, { ...idle, ignition: false })).toBe(0);
    expect(run(smoke, 3)).toBeGreaterThan(10);
    run(smoke, 9);
    expect(run(smoke, 3)).toBe(0);
  });

  it("puffs on a throttle blip and on lifting off", () => {
    const smoke = warm();
    expect(run(smoke, 0.2, { ...idle, throttle: 1 })).toBeGreaterThan(0);
    run(smoke, 2, { ...idle, throttle: 1 });
    expect(run(smoke, 0.5, { ...idle, throttle: 1 })).toBe(0);
    expect(run(smoke, 0.2)).toBeGreaterThan(0);
    run(smoke, 2);
    expect(run(smoke, 0.5)).toBe(0);
  });

  it("puffs on a gear change and with a flame in the pipe", () => {
    const smoke = warm();
    expect(run(smoke, 0.2, { ...idle, gear: 2 })).toBeGreaterThan(0);
    run(smoke, 2, { ...idle, gear: 2 });
    smoke.pop("bang");
    expect(run(smoke, 0.2, { ...idle, gear: 2 })).toBeGreaterThan(0);
  });

  it("has nothing to say with the engine off", () => {
    const smoke = warm();
    smoke.pop("bang");
    expect(run(smoke, 1, { ignition: false, throttle: 1, gear: 2 })).toBe(0);
  });
});

describe("smoke and the physics", () => {
  it("only reads the slip the handling reports", () => {
    const chassis = chassisOf(loadConfig("supra_mk4"), 4.5);
    const drive = (watch: boolean) => {
      const motion: Motion = { vy: 0, r: 0, delta: 0 };
      const smoke = new Smoke();
      const out: number[] = [];
      for (let i = 0; i < 240; i++) {
        const slide = stepHandling(motion, chassis, { vx: 22, steer: 1, accel: 3, mu: 0.8, wheelspin: 0.6 }, 1 / 60);
        if (watch) {
          const amount = tyreSmokeAmount(rear, { ...rolling, slide, spin: 0.6 });
          if (tyreSmokeRate(amount, 22) > 0) puff(smoke);
          smoke.update(1 / 60, 1, 1);
        }
        out.push(slide, motion.vy, motion.r, motion.delta);
      }
      smoke.dispose();
      return out;
    };
    expect(drive(true)).toEqual(drive(false));
  });
});
