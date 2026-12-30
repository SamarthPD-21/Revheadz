import { describe, expect, it } from "vitest";
import { BoxGeometry, Group, Matrix4, Mesh, MeshBasicMaterial, MeshLambertMaterial, ShaderLib, Vector3, type WebGLProgramParametersWithUniforms, type WebGLRenderer } from "three";
import { TyreContacts } from "../components/cruise/tyreContact";
import type { CarModel } from "../components/cruise/carModel";
import { SHADOW_VOLUMES, TYRE_PATCH_LENGTH, TYRE_PATCH_MARGIN, TYRE_PATCH_OPACITY, ShadowFitter,contactGrounding, shadowBiasForTexel, shadowNormalBiasForTexel, shadowTexel, snapShadowFocus, tyrePatchAlpha } from "../lib/cruise/shadows";
import { SHADOW_FILTERS, applyShadowFilter, shadowChunk, shadowFilterForTier } from "../components/cruise/shadowFilter";

const LEVELS = ["on", "high"] as const;
const SUNS = [new Vector3(0.3, 0.8, 0.2), new Vector3(0.05, 0.12, 0.99), new Vector3(-0.9, 0.2, 0.1)].map((v) => v.normalize());

/** A world point in the light's frame. */
function lightSpace(point: Vector3, sun: Vector3): Vector3 {
  const basis = new Matrix4().lookAt(sun, new Vector3(), new Vector3(0, 1, 0));
  return point.clone().applyMatrix4(basis.transpose());
}

describe("tyre contact patch", () => {
  it("is solid under the middle of the footprint and fades out to nothing at its rim", () => {
    expect(tyrePatchAlpha(0, 0)).toBe(1);
    expect(tyrePatchAlpha(0.2, 0.45)).toBe(1);
    expect(tyrePatchAlpha(1, 0)).toBe(0);
    expect(tyrePatchAlpha(0, -1)).toBe(0);
    let last = 1;
    for (let x = 0; x <= 1; x += 0.05) {
      const alpha = tyrePatchAlpha(x, 0);
      expect(alpha).toBeLessThanOrEqual(last);
      last = alpha;
    }
  });

  it("is feathered all round, with no hard step anywhere", () => {
    for (let t = 0; t < 1; t += 1 / 32) {
      expect(Math.abs(tyrePatchAlpha(t, 0) - tyrePatchAlpha(t + 1 / 32, 0))).toBeLessThan(0.1);
      expect(Math.abs(tyrePatchAlpha(0, t) - tyrePatchAlpha(0, t + 1 / 32))).toBeLessThan(0.1);
    }
  });

  it("stays within a few centimetres of the tyre and is already half faded at its side", () => {
    const tyre = 0.25;
    const half = (tyre + TYRE_PATCH_MARGIN) / 2;
    expect(half - tyre / 2).toBeLessThanOrEqual(0.05);
    expect(tyrePatchAlpha(0, tyre / 2 / half)).toBeLessThan(0.55);
    expect(TYRE_PATCH_LENGTH).toBeLessThanOrEqual(0.7);
    expect(TYRE_PATCH_OPACITY).toBeLessThanOrEqual(0.6);
  });

  it("rides the road under a loaded wheel and goes when the wheel is off it", () => {
    const root = new Group();
    const node = new Group();
    const rotor = new Mesh(new BoxGeometry(0.66, 0.66, 0.25));
    node.position.set(1, 0.33, 0.75);
    rotor.position.copy(node.position);
    root.add(node, rotor);
    const contacts = new TyreContacts({ root, wheels: [{ node, rotor }] } as unknown as CarModel);
    const patch = root.getObjectByName("tyre-contact") as Mesh;
    const rest = patch.position.y;
    expect(patch.scale.z).toBeCloseTo(0.25 + TYRE_PATCH_MARGIN, 6);
    contacts.update([1], [{ drop: 0.08 }], false);
    expect(patch.position.y).toBeCloseTo(rest + 0.08, 6);
    expect((patch.material as MeshBasicMaterial).opacity).toBeCloseTo(TYRE_PATCH_OPACITY, 6);
    contacts.update([0], [{ drop: -0.1 }], false);
    expect(patch.visible).toBe(false);
    contacts.update([1], [{ drop: 0 }], true);
    expect(patch.visible).toBe(false);
    contacts.dispose();
    expect(root.getObjectByName("tyre-contact")).toBeUndefined();
  });
});

describe("shadow volume", () => {
  it("snaps focus to the light texel grid", () => {
    const dir = new Vector3(0.4, 1, 0.2).normalize();
    const snapped = lightSpace(snapShadowFocus(new Vector3(10.2, 0, 5.1), dir, 96, 1024, new Vector3()), dir);
    const texel = 96 / 1024;
    expect(snapped.x / texel).toBeCloseTo(Math.round(snapped.x / texel), 6);
    expect(snapped.y / texel).toBeCloseTo(Math.round(snapped.y / texel), 6);
  });

  it("keeps one size and one texel grid while the car drives and the camera turns", () => {
    for (const level of LEVELS) for (const sun of SUNS) {
      const fitter = new ShadowFitter();
      const texel = shadowTexel(level);
      for (let i = 0; i < 200; i++) {
        const heading = i * 0.047;
        const fit = fitter.update(new Vector3(i * 0.83, Math.sin(i / 9), i * 0.31), Math.cos(heading), Math.sin(heading), sun, level);
        expect(fit.halfSpan).toBe(SHADOW_VOLUMES[level].halfSpan);
        expect(fit.far).toBe(SHADOW_VOLUMES[level].far);
        expect(fit.texel).toBe(texel);
        const c = lightSpace(new Vector3(fit.centerX, fit.centerY, fit.centerZ), sun);
        expect(Math.abs(c.x / texel - Math.round(c.x / texel))).toBeLessThan(1e-5);
        expect(Math.abs(c.y / texel - Math.round(c.y / texel))).toBeLessThan(1e-5);
      }
    }
  });

  it("contains the car, the road ahead, the roadside and casters toward the sun", () => {
    const focus = new Vector3(100, 1, 50);
    for (const level of LEVELS) for (const sun of SUNS) for (let h = 0; h < 8; h++) {
      const fx = Math.cos(h * Math.PI / 4), fz = Math.sin(h * Math.PI / 4);
      const fit = new ShadowFitter().update(focus, fx, fz, sun, level);
      const centre = lightSpace(new Vector3(fit.centerX, fit.centerY, fit.centerZ), sun);
      for (const [ahead, side] of [[-6, 0], [0, 3], [0, -3], [30, 0], [15, 15], [15, -15]]) {
        const p = lightSpace(new Vector3(focus.x + fx * ahead - fz * side, focus.y, focus.z + fz * ahead + fx * side), sun).sub(centre);
        expect(Math.abs(p.x)).toBeLessThan(fit.halfSpan);
        expect(Math.abs(p.y)).toBeLessThan(fit.halfSpan);
        expect(fit.back - p.z).toBeGreaterThan(fit.near);
        expect(fit.back - p.z).toBeLessThan(fit.far);
      }
      // a tree well off screen, up the sun's ray from the car
      const caster = lightSpace(focus.clone().addScaledVector(sun, 100), sun).sub(centre);
      expect(fit.back - caster.z).toBeGreaterThan(fit.near);
    }
  });

  it("holds the bias at a few centimetres that follow the texel size", () => {
    for (const range of [299, 359]) {
      expect(-shadowBiasForTexel(0.05, range) * range).toBeCloseTo(0.03, 6);
      expect(-shadowBiasForTexel(0.1, range) * range).toBeCloseTo(0.04, 6);
    }
    expect(shadowNormalBiasForTexel(0.1)).toBeGreaterThan(shadowNormalBiasForTexel(0.07));
  });

  it("presses the contact patch down with load and lifts it with the wheels", () => {
    expect(contactGrounding(1, 0, false)).toBe(1);
    expect(contactGrounding(1, 0.2, false)).toBeLessThan(1);
    expect(contactGrounding(0.5, 0, false)).toBeLessThan(1);
    expect(contactGrounding(1, 0, true)).toBe(0);
  });
});

describe("shadow filter", () => {
  const compile = (material: MeshLambertMaterial) => {
    const shader = { fragmentShader: ShaderLib.lambert.fragmentShader, vertexShader: ShaderLib.lambert.vertexShader, uniforms: {} } as unknown as WebGLProgramParametersWithUniforms;
    material.onBeforeCompile(shader, {} as WebGLRenderer);
    return shader.fragmentShader;
  };
  const taps = (source: string) => source.split("shadow += sfCompare(").length - 1;

  it("replaces the sun's PCF in the installed three.js on every level that casts", () => {
    for (const [tier, shadows, samples] of [["medium", "on", 4], ["high", "on", 8], ["high", "high", 8], ["ultra", "high", 12]] as const) {
      const material = new MeshLambertMaterial();
      expect(applyShadowFilter(material, shadowFilterForTier(tier, shadows))).toBe(true);
      const source = compile(material);
      expect(source).not.toContain("#include <shadowmap_pars_fragment>");
      expect(taps(source)).toBe(samples);
      expect(source).toContain("texture2DCompare");
      expect(source).toContain("getPointShadow");
    }
  });

  it("widens with distance, and searches for blockers only on ultra", () => {
    for (const config of [SHADOW_FILTERS.on, SHADOW_FILTERS.sharpOn, SHADOW_FILTERS.high, SHADOW_FILTERS.ultra]) {
      expect(config.nearRadius).toBeLessThan(config.farRadius);
      expect(config.farRadius).toBeLessThanOrEqual(config.maxRadius);
      expect(shadowChunk(config).includes("sfGap")).toBe(config === SHADOW_FILTERS.ultra);
    }
  });

  it("changes the program key with the level and leaves materials alone with shadows off", () => {
    const material = new MeshLambertMaterial();
    const before = material.customProgramCacheKey;
    expect(applyShadowFilter(material, SHADOW_FILTERS.off)).toBe(false);
    expect(material.customProgramCacheKey).toBe(before);
    applyShadowFilter(material, SHADOW_FILTERS.on);
    const key = material.customProgramCacheKey();
    expect(applyShadowFilter(material, SHADOW_FILTERS.on)).toBe(false);
    expect(applyShadowFilter(material, SHADOW_FILTERS.ultra)).toBe(true);
    expect(material.customProgramCacheKey()).not.toBe(key);
  });

  it("keeps different compile hooks in different programs", () => {
    const [a, b] = [new MeshLambertMaterial(), new MeshLambertMaterial()];
    a.onBeforeCompile = (shader) => { shader.fragmentShader += "// a"; };
    b.onBeforeCompile = (shader) => { shader.fragmentShader += "// b"; };
    applyShadowFilter(a, SHADOW_FILTERS.on);
    applyShadowFilter(b, SHADOW_FILTERS.on);
    expect(a.customProgramCacheKey()).not.toBe(b.customProgramCacheKey());
  });
});
