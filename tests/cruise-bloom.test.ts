import * as THREE from "three";
import { OutputShader } from "three/examples/jsm/shaders/OutputShader.js";
import { describe, expect, it } from "vitest";
import { BLOOM_SIGNAL, EmissiveBloom, emissiveSignal, emitAdditive, preserveSignal } from "../components/cruise/emissiveBloom";
import { fitHeadlamps, headlampMaterial } from "../components/cruise/carHeadlamps";
import { RoadReflection } from "../components/cruise/roadReflection";
import { fuseSpeedBlur } from "../components/cruise/speedBlur";
import { DEFAULTS, PRESETS, graphicsOf, presetPatch } from "../components/cruise/settings";
import {
  BLOOM_KNEE, BLOOM_THRESHOLD, REFLECTOR_WEIGHT, bloomLevels, bloomSize, brightPart, encodeAlpha, extracted, reflectorWeight, sunBloomWeight,
} from "../lib/cruise/bloom";

const compile = (material: THREE.Material) => {
  const shader = {
    uniforms: {} as Record<string, THREE.IUniform>,
    vertexShader: "#include <common>\n#include <project_vertex>",
    fragmentShader: "#include <common>\nvoid main() {\n#include <emissivemap_fragment>\n#include <opaque_fragment>\n}",
  };
  material.onBeforeCompile(shader as unknown as Parameters<THREE.Material["onBeforeCompile"]>[0], {} as THREE.WebGLRenderer);
  return shader;
};

describe("soft-knee threshold", () => {
  it("is continuous and never falls across the knee", () => {
    let last = brightPart(0);
    for (let peak = 0.001; peak < 3; peak += 0.001) {
      const next = brightPart(peak);
      expect(next).toBeGreaterThanOrEqual(last);
      expect(next - last).toBeLessThan(0.002);
      last = next;
    }
    expect(brightPart(3)).toBeCloseTo(3 - BLOOM_THRESHOLD);
  });

  it("gives nothing below the knee", () => {
    for (const peak of [0, 0.3, BLOOM_THRESHOLD - BLOOM_KNEE]) expect(brightPart(peak)).toBe(0);
  });

  it("lets a pure red brake light through, keeping its colour", () => {
    const [r, g, b] = extracted([4, 0.04, 0.03], 0);
    expect(r).toBeCloseTo(3);
    expect(g / r).toBeCloseTo(0.01);
    expect(b / r).toBeCloseTo(0.0075);
  });

  it("takes nothing from an ordinary surface however bright, and caps the sun", () => {
    expect(extracted([9, 9, 9], 1)).toEqual([0, 0, 0]);
    expect(extracted([9, 9, 9], 2)).toEqual([0, 0, 0]);
    expect(extracted([40000, 30000, 20000], 0)[0]).toBeLessThan(8);
  });

  it("drops broken pixels, which the filters would otherwise spread into black blocks", () => {
    for (const bad of [NaN, Infinity, -Infinity]) {
      expect(extracted([bad, 2, 2], 0)).toEqual([0, 0, 0]);
      expect(extracted([2, 2, bad], 0)).toEqual([0, 0, 0]);
      expect(extracted([2, 2, 2], bad)).toEqual([0, 0, 0]);
    }
    const shader = new EmissiveBloom().materials[0].fragmentShader;
    expect(shader).toContain("if (!all(lessThan(abs(c), vec4(");
  });

  it("holds reflectors to a small share", () => {
    expect(reflectorWeight(0)).toBe(0);
    for (const gain of [0.4, 1.6, 50]) expect(reflectorWeight(gain)).toBeLessThanOrEqual(REFLECTOR_WEIGHT);
    expect(reflectorWeight(1.6)).toBe(REFLECTOR_WEIGHT);
    expect(REFLECTOR_WEIGHT).toBeLessThan(0.5);
  });

  it("gives the sun a share only while its disc is low and showing", () => {
    expect(sunBloomWeight(-3, 0)).toBe(0);
    expect(sunBloomWeight(4, 0)).toBeGreaterThan(0.3);
    expect(sunBloomWeight(45, 0)).toBe(0);
    expect(sunBloomWeight(4, 0.9)).toBe(0);
  });
});

describe("alpha encoding", () => {
  const over = (dst: number, src: number) => src + dst * (1 - src);

  it("survives the multisample resolve as emission by coverage", () => {
    const samples = [encodeAlpha(1), encodeAlpha(1), 1, 1];
    expect(1 - samples.reduce((a, b) => a + b) / 4).toBeCloseTo(0.5);
    expect(encodeAlpha(7)).toBe(0);
    expect(encodeAlpha(-1)).toBe(1);
  });

  it("is dimmed by a transparent overlay in proportion to its opacity", () => {
    for (const opacity of [0, 0.25, 0.9, 1]) expect(1 - over(encodeAlpha(0.8), opacity)).toBeCloseTo(0.8 * (1 - opacity));
  });

  it("is written after the opaque output, only for opaque materials, from the shared switch", () => {
    const material = new THREE.MeshStandardMaterial();
    emissiveSignal(material);
    const key = material.customProgramCacheKey();
    emissiveSignal(material);
    expect(material.customProgramCacheKey()).toBe(key);
    const shader = compile(material);
    expect(shader.uniforms.uBloomSignal).toBe(BLOOM_SIGNAL);
    const source = shader.fragmentShader;
    expect(source.indexOf("#include <opaque_fragment>")).toBeLessThan(source.indexOf("gl_FragColor.a = 1.0 -"));
    expect(source).toContain("#ifdef OPAQUE");
    expect(source.match(/gl_FragColor\.a/g)).toHaveLength(1);
    material.dispose();
  });

  it("keeps the lamp signal when the lens is fitted", () => {
    const head = headlampMaterial();
    const body = new THREE.Group();
    body.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial()));
    const lens = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.2).rotateY(Math.PI / 2).translate(2, 0, 0.5), head);
    body.add(lens);
    const cores = fitHeadlamps(body, head, [], 2)!;
    const source = compile(head).fragmentShader;
    expect(source).toContain("totalEmissiveRadiance *= lensGain");
    expect(source).toContain("gl_FragColor.a = 1.0 -");
    expect(cores.uniforms.uBloomSignal).toBe(BLOOM_SIGNAL);
    expect(cores.fragmentShader).toContain("1.0 - uBloomSignal");
  });

  it("marks reflectors within their bound and leaves road markings out", () => {
    const reflection = new RoadReflection();
    const road = new THREE.MeshStandardMaterial();
    const stud = new THREE.MeshStandardMaterial();
    reflection.apply(road, 3, new THREE.Texture());
    reflection.apply(stud, 5);
    expect(compile(road).fragmentShader).not.toContain("uBloomSignal");
    const source = compile(stud).fragmentShader;
    expect(source).toContain("retroGain = min(retroGain, 1.6)");
    expect(source).toContain("uBloomSignal");
    expect(source).toContain(REFLECTOR_WEIGHT.toFixed(3));
  });

  it("lets additive glows pass over without touching the signal", () => {
    const haze = new THREE.MeshBasicMaterial({ blending: THREE.AdditiveBlending, transparent: true });
    preserveSignal(haze);
    expect([haze.blending, haze.blendSrc, haze.blendDst]).toEqual([THREE.CustomBlending, THREE.SrcAlphaFactor, THREE.OneFactor]);
    expect([haze.blendSrcAlpha, haze.blendDstAlpha]).toEqual([THREE.ZeroFactor, THREE.OneFactor]);
  });

  it("lets additive emitters mark themselves only while the signal is on", () => {
    const flame = new THREE.MeshBasicMaterial({ transparent: true });
    emitAdditive(flame, 0.5);
    expect([flame.blendEquationAlpha, flame.blendSrcAlpha, flame.blendDstAlpha]).toEqual([THREE.ReverseSubtractEquation, THREE.ConstantAlphaFactor, THREE.OneFactor]);
    expect(flame.blendAlpha).toBe(0);
    BLOOM_SIGNAL.value = 1;
    expect(flame.blendAlpha).toBe(0.5);
    BLOOM_SIGNAL.value = 0;
  });
});

describe("bloom targets", () => {
  it("halves and rounds up, never to nothing", () => {
    expect(bloomSize(1001, 0)).toBe(501);
    expect(bloomSize(1001, 1)).toBe(251);
    expect(bloomSize(3, 4)).toBe(1);
  });

  it("uses three, four and five levels up the tiers", () => {
    expect([bloomLevels("compact"), bloomLevels("standard"), bloomLevels("enhanced"), bloomLevels("off")]).toEqual([3, 4, 5, 3]);
    const levels = PRESETS.map((p) => bloomLevels(graphicsOf({ ...DEFAULTS, ...presetPatch(p.id) }).bloomTier));
    expect(levels).toEqual([3, 3, 4, 5]);
    expect(graphicsOf({ ...DEFAULTS, ...presetPatch("low") }).bloom).toBe(false);
    expect(graphicsOf({ ...DEFAULTS, ...presetPatch("low"), bloom: true })).toMatchObject({ bloom: true, bloomTier: "compact" });
  });

  it("draws one extraction and a pass each way per further level, then frees what it owns", () => {
    const bloom = new EmissiveBloom();
    bloom.setSize(1001, 501);
    expect(bloom.targets.map((t) => [t.width, t.height])).toEqual([[501, 251], [251, 126], [126, 63], [63, 32], [32, 16]]);
    expect(bloom.targets.every((t) => !t.depthBuffer && t.samples === 0 && t.texture.type === THREE.HalfFloatType)).toBe(true);
    const drawn: unknown[] = [];
    let target: unknown = null;
    const renderer = {
      autoClear: true,
      setRenderTarget: (next: unknown) => (target = next),
      render: () => drawn.push(target),
    } as unknown as THREE.WebGLRenderer;
    const read = new THREE.WebGLRenderTarget(1001, 501);
    for (const levels of [3, 4, 5]) {
      drawn.length = 0;
      bloom.levels = levels;
      bloom.render(renderer, read, read);
      expect(drawn).toHaveLength(levels * 2 - 1);
      expect(drawn.at(-1)).toBe(bloom.targets[0]);
      expect(renderer.autoClear).toBe(true);
    }
    let freed = 0;
    for (const item of [...bloom.targets, ...bloom.materials]) (item as THREE.EventDispatcher<{ dispose: object }>).addEventListener("dispose", () => freed++);
    bloom.dispose();
    expect(freed).toBe(bloom.targets.length + bloom.materials.length);
  });
});

describe("output shader", () => {
  it("adds the glow before tone mapping and hands the canvas a solid alpha", () => {
    const source = fuseSpeedBlur(OutputShader.fragmentShader);
    const tone = source.indexOf("NeutralToneMapping( gl_FragColor.rgb )");
    expect(source.indexOf("texture2D(tBloom")).toBeLessThan(tone);
    expect(source.lastIndexOf("gl_FragColor.a = 1.0;")).toBeGreaterThan(source.indexOf("sRGBTransferOETF( gl_FragColor )"));
  });
});
