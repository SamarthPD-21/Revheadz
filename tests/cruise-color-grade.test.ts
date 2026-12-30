import * as THREE from "three";
import { OutputShader } from "three/examples/jsm/shaders/OutputShader.js";
import { describe, expect, it, vi } from "vitest";
import { Atmosphere, sunElevation } from "../components/cruise/atmosphere";
import { DEFAULTS, PRESETS, graphicsOf, restoreSettings } from "../components/cruise/settings";
import { fuseSpeedBlur } from "../components/cruise/speedBlur";
import { applyGrade, displayExposure, createGrade, fusedStrength, resolveGrade, type Grade, type GradeInput } from "../lib/cruise/colorGrade";

vi.mock("three", async (original) => {
  const three = await original<typeof import("three")>();
  return {
    ...three,
    PMREMGenerator: class {
      fromScene() { return { texture: new three.Texture(), dispose() {} }; }
      dispose() {}
    },
  };
});

const CLEAR: GradeInput = { elevation: 40, cloud: 0, haze: 0, wet: 0, rain: 0, winter: 0 };
const grade = (input: Partial<GradeInput> = {}) => resolveGrade(createGrade(), { ...CLEAR, ...input });
const LUMA = (c: { r: number; g: number; b: number }) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
const TINTS = ["shadow", "highlight", "sun", "sky"] as const;
const flat = (g: Grade) => [g.exposure, g.contrast, g.saturation, ...TINTS.flatMap((k) => [g[k].r, g[k].g, g[k].b])];
const graded = (g: Grade, r: number, gr: number, b: number, strength = 1) => applyGrade({ r, g: gr, b }, g, strength);

const WEATHERS: Partial<GradeInput>[] = [
  {},
  { cloud: 0.35, haze: 0.083 },
  { cloud: 0.7, haze: 1 },
  { cloud: 1, rain: 1, haze: 0.442, wet: 1 },
  { winter: 1 },
  { winter: 1, cloud: 1, haze: 0.25 },
];

describe("grade resolver", () => {
  it("is the identity at clear noon", () => {
    const g = grade();
    expect([g.exposure, g.saturation]).toEqual([1, 1]);
    expect(g.contrast).toBeCloseTo(0, 6);
    for (const k of TINTS) for (const v of [g[k].r, g[k].g, g[k].b]) expect(v).toBeCloseTo(1, 6);
  });

  it("writes into the record it is given without replacing any part of it", () => {
    const out = createGrade();
    const parts = [out, out.sun, out.sky, out.shadow, out.highlight, out.weights];
    const result = resolveGrade(out, { ...CLEAR, elevation: 0, rain: 1 });
    [result, result.sun, result.sky, result.shadow, result.highlight, result.weights].forEach((part, i) => expect(part).toBe(parts[i]));
  });

  it("keeps normalized time and weather weights and bounded coefficients", () => {
    for (let elevation = -90; elevation <= 90; elevation += 1.5) {
      for (const weather of [...WEATHERS, { cloud: 9, haze: -3, wet: 4, rain: 7, winter: 5 }]) {
        const g = grade({ elevation, ...weather });
        const { clear, rain, fog, winter, noon, golden, blue, night } = g.weights;
        expect(clear + rain + fog + winter).toBeCloseTo(1, 6);
        expect(noon + golden + blue + night).toBeCloseTo(1, 6);
        expect(g.exposure).toBeGreaterThanOrEqual(0.9);
        expect(g.exposure).toBeLessThanOrEqual(1.08);
        expect(Math.abs(g.contrast)).toBeLessThanOrEqual(0.15);
        expect(g.saturation).toBeGreaterThanOrEqual(0.75);
        expect(g.saturation).toBeLessThanOrEqual(1.12);
        for (const k of TINTS) {
          expect(LUMA(g[k])).toBeCloseTo(1, 6);
          for (const v of [g[k].r, g[k].g, g[k].b]) {
            expect(v).toBeGreaterThan(0.8);
            expect(v).toBeLessThan(1.2);
          }
        }
      }
    }
  });

  it("stays finite for unusable inputs", () => {
    const g = grade({ elevation: NaN, cloud: Infinity, haze: NaN, wet: -Infinity, rain: NaN, winter: NaN });
    for (const v of flat(g)) expect(Number.isFinite(v)).toBe(true);
    const out = graded(grade({ elevation: 0 }), 1e9, NaN, -5);
    for (const v of [out.r, out.g, out.b]) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it("changes smoothly with the sun and through midnight", () => {
    for (const weather of WEATHERS) {
      let last = flat(grade({ elevation: -30, ...weather }));
      for (let elevation = -30; elevation <= 30; elevation += 0.05) {
        const next = flat(grade({ elevation, ...weather }));
        next.forEach((v, i) => expect(Math.abs(v - last[i])).toBeLessThan(0.006));
        last = next;
      }
    }
    for (const season of ["summer", "winter", "autumn"] as const) {
      const before = flat(grade({ elevation: sunElevation(23.999, season) }));
      const after = flat(grade({ elevation: sunElevation(0.001, season) }));
      before.forEach((v, i) => expect(after[i]).toBeCloseTo(v, 4));
    }
  });

  it("gives dawn, noon, dusk, night, rain, fog and winter their own palettes", () => {
    const palettes = [{ elevation: 4 }, {}, { elevation: -5 }, { elevation: -18 }, WEATHERS[3], WEATHERS[2], { winter: 1 }].map((input) => flat(grade(input)));
    for (let a = 0; a < palettes.length; a++) {
      for (let b = a + 1; b < palettes.length; b++) {
        expect(Math.max(...palettes[a].map((v, i) => Math.abs(v - palettes[b][i])))).toBeGreaterThan(0.02);
      }
    }
    const gold = grade({ elevation: 3 });
    expect(gold.highlight.r).toBeGreaterThan(gold.highlight.b);
    expect(gold.sun.r).toBeGreaterThan(gold.sun.b);
    const night = grade({ elevation: -18 });
    expect(night.shadow.b).toBeGreaterThan(night.shadow.r);
    expect(grade(WEATHERS[3]).saturation).toBeLessThan(0.9);
  });
});

describe("display transform", () => {
  const every = () => WEATHERS.flatMap((weather) => [-18, -5, 3, 40].map((elevation) => grade({ elevation, ...weather })));

  it("leaves colours alone for the identity grade and at no strength", () => {
    for (const [g, strength] of [[grade(), 1], [grade({ elevation: -18 }), 0]] as const) {
      const out = graded(g, 0.8, 0.3, 0.05, strength);
      expect(out.r).toBeCloseTo(0.8, 6);
      expect(out.g).toBeCloseTo(0.3, 6);
      expect(out.b).toBeCloseTo(0.05, 6);
    }
  });

  it("keeps black, white and the order of greys", () => {
    for (const g of every()) {
      expect(LUMA(graded(g, 0, 0, 0))).toBe(0);
      const white = graded(g, 1, 1, 1);
      expect(Math.min(white.r, white.g, white.b)).toBeGreaterThan(0.995);
      let last = 0;
      for (let v = 0.002; v <= 1; v += 0.002) {
        const luminance = LUMA(graded(g, v, v, v));
        expect(luminance).toBeGreaterThan(last);
        expect(Math.abs(luminance - v)).toBeLessThan(0.02);
        last = luminance;
      }
    }
  });

  it("keeps a noon grey neutral and leaves a lit tail lamp its colour", () => {
    const noon = graded(grade(), 0.18, 0.18, 0.18);
    expect(noon.r).toBeCloseTo(noon.g, 6);
    expect(noon.b).toBeCloseTo(noon.g, 6);
    for (const g of every()) {
      const lamp = graded(g, 0.9, 0.02, 0.01);
      expect(lamp.r).toBeCloseTo(0.9, 3);
      expect(lamp.g).toBeCloseTo(0.02, 3);
    }
  });

  it("comes in from nothing where the glow takes the frame into the composer", () => {
    expect(fusedStrength(0)).toBe(0);
    expect(fusedStrength(0.02)).toBe(0);
    expect(fusedStrength(0.0201)).toBeLessThan(0.001);
    expect(fusedStrength(0.3)).toBe(1);
  });

  it("is applied after tone mapping and before the sRGB transfer", () => {
    const source = fuseSpeedBlur(OutputShader.fragmentShader);
    const at = source.indexOf("applyGrade(gl_FragColor.rgb)");
    expect(at).toBeGreaterThan(source.indexOf("NeutralToneMapping( gl_FragColor.rgb )"));
    expect(at).toBeLessThan(source.indexOf("sRGBTransferOETF( gl_FragColor )"));
    expect(source.match(/sRGBTransferOETF/g)).toHaveLength(1);
  });
});

describe("grade setting", () => {
  it("reaches the scene per preset and can be turned off", () => {
    expect(PRESETS.map((p) => graphicsOf({ ...DEFAULTS, ...p.q }).colorGrade)).toEqual(["lighting", "lighting", "fused", "fused"]);
    expect(graphicsOf({ ...DEFAULTS, colorGrade: "off" }).colorGrade).toBe("off");
    expect(restoreSettings({ hour: 3 }).colorGrade).toBe("auto");
  });
});

describe("lighting grade", () => {
  const build = () => {
    const renderer = { toneMappingExposure: 1.1, getClearColor: (c: THREE.Color) => c } as unknown as THREE.WebGLRenderer;
    const atmosphere = new Atmosphere(renderer);
    const internals = atmosphere as unknown as { flare: object; pmrem: { generate(): { texture: THREE.Texture; dispose(): void } } };
    internals.flare = Object.assign(new THREE.Object3D(), { dispose() {} });
    internals.pmrem.generate = () => ({ texture: new THREE.Texture(), dispose() {} });
    return { atmosphere, renderer, scene: new THREE.Scene() };
  };
  const look = ({ atmosphere, renderer, scene }: ReturnType<typeof build>) => [
    renderer.toneMappingExposure,
    atmosphere.sun.intensity,
    atmosphere.hemi.intensity,
    ...atmosphere.sun.color.toArray(),
    ...atmosphere.hemi.color.toArray(),
    ...(scene.fog as THREE.FogExp2).color.toArray(),
  ];

  it("colours the lights in place and gives back the original light when off", () => {
    const off = build();
    off.atmosphere.grading = false;
    off.atmosphere.set(19.2, "clear", off.scene);
    const on = build();
    const sun = on.atmosphere.sun.color;
    on.atmosphere.set(19.2, "clear", on.scene);
    expect(on.atmosphere.sun.color).toBe(sun);
    expect(look(on)[3] / look(on)[5]).toBeGreaterThan(look(off)[3] / look(off)[5]);
    expect(on.atmosphere.sun.intensity).toBe(off.atmosphere.sun.intensity);
    expect(on.atmosphere.hemi.intensity).toBe(off.atmosphere.hemi.intensity);
    expect(on.atmosphere.light.fog.equals(off.atmosphere.light.fog)).toBe(true);
    on.atmosphere.grading = false;
    on.atmosphere.set(19.2, "clear", on.scene);
    look(on).forEach((v, i) => expect(v).toBeCloseTo(look(off)[i], 10));
  }, 60_000);

  it("does not pump the exposure when lamp glare comes and goes", () => {
    const world = build();
    world.atmosphere.set(22, "rain", world.scene);
    const settled = world.renderer.toneMappingExposure;
    world.atmosphere.setGlare(1);
    expect(world.renderer.toneMappingExposure).toBeCloseTo(settled * 0.86, 10);
    world.atmosphere.setGlare(0);
    expect(world.renderer.toneMappingExposure).toBeCloseTo(settled, 10);
  }, 60_000);
});

it("restores legacy tone settings and bounds both exposure curves", () => {
  expect(restoreSettings({}).toneMapping).toBe("neutral");
  expect(restoreSettings({ toneMapping: "invalid" }).toneMapping).toBe("neutral");
  expect(graphicsOf(restoreSettings({ toneMapping: "aces" })).toneMapping).toBe("aces");
  for (const aces of [true, false]) {
    expect(displayExposure(0, 1, aces)).toBe(0.45);
    expect(displayExposure(10, 0, aces)).toBe(1.45);
  }
});
