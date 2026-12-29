import * as THREE from "three";
import { describe, expect, it, vi } from "vitest";
import type { Drive } from "../components/cruise/scene";
import { BEAM_ANGLE, BEAM_DECAY, BEAM_PENUMBRA, BEAM_PROFILES, REFLECTOR_RANGE, adaptGlare, beamTransmission, headlightsOn, moonlightAmbient, moonPhase, toggleHeadlights, type Beam } from "../lib/cruise/headlights";
import { DEFAULTS } from "../components/cruise/settings";
import { FIXED_WEATHER, weatherAt } from "../lib/cruise/forecast";
import { headlampProjection } from "../components/cruise/carLighting";
import { DistantLights } from "../components/cruise/distantLights";
import { NightRoad, lampHaze, roadGlow } from "../components/cruise/nightRoad";
import { Landscape } from "../lib/cruise/terrain";
import { smoothstep } from "../lib/cruise/noise";
import { bridgeAt } from "../lib/cruise/verge";
import { RoadReflection } from "../components/cruise/roadReflection";
import { CarReflections } from "../components/cruise/carEnvironment";
import { isReverseLightMaterial } from "../components/cruise/carGltf";
import { roadMarkingMask } from "../components/cruise/world";
import { ScatterInputs } from "../components/cruise/volumetricPass";
import { sceneStub } from "./sceneStub";

describe("night driving", () => {
  it("defaults old settings to automatic low beams", () => {
    const restored = { ...DEFAULTS, ...{ hour: 12, weather: "clear" } };
    expect(restored.headlights).toBe("auto");
    expect(restored.beam).toBe("low");
  });

  it("recognizes named and model-specific white reverse lamps", () => {
    expect(isReverseLightMaterial("reverse_light", "amg_c63")).toBe(true);
    expect(isReverseLightMaterial("White_Lights", "porsche_gt3rs")).toBe(true);
    expect(isReverseLightMaterial("white_lights", "skyline_r34")).toBe(true);
    expect(isReverseLightMaterial("White", "supra_mk4")).toBe(false);
  });

  it("switches automatic lamps on from dusk through dawn using sun altitude", () => {
    for (const elevation of [-45, -6, 0, 3]) expect(headlightsOn("auto", elevation, FIXED_WEATHER.clear, true)).toBe(true);
    expect(headlightsOn("auto", 3.01, FIXED_WEATHER.clear, true)).toBe(false);
    expect(headlightsOn("auto", 60, FIXED_WEATHER.haze, true)).toBe(false);
  });

  it("turns on in rain, fog and winter snow during daylight", () => {
    for (const weather of [FIXED_WEATHER.rain, FIXED_WEATHER.fog, weatherAt("rain", 7, 0, "winter")]) {
      expect(headlightsOn("auto", 60, weather, true)).toBe(true);
      expect(headlightsOn("off", -10, weather, true)).toBe(false);
      expect(headlightsOn("on", 60, weather, false)).toBe(false);
    }
    expect(headlightsOn("on", 60, FIXED_WEATHER.clear, true)).toBe(true);
    expect(headlightsOn("auto", -20, FIXED_WEATHER.clear, false)).toBe(false);
  });

  it("toggles the actual automatic state with a manual override", () => {
    expect(toggleHeadlights("auto", -10, FIXED_WEATHER.clear)).toBe("off");
    expect(toggleHeadlights("auto", 50, FIXED_WEATHER.clear)).toBe("on");
    expect(toggleHeadlights("off", -10, FIXED_WEATHER.clear)).toBe("on");
    expect(toggleHeadlights("on", 50, FIXED_WEATHER.clear)).toBe("off");
  });

  it("has a reproducible lunar phase per seed", () => {
    expect(moonPhase(42)).toBe(moonPhase(42));
    expect(moonPhase(42)).not.toBe(moonPhase(43));
    expect(moonPhase(42)).toBeGreaterThanOrEqual(0);
    expect(moonPhase(42)).toBeLessThan(Math.PI * 2);
  });

  it("scales the extra ambient light with phase, night and cloud", () => {
    const full = moonlightAmbient(0, 1, 0);
    expect(full).toBeLessThan(0.15);
    expect(moonlightAmbient(Math.PI, 1, 0)).toBeLessThan(full / 4);
    expect(moonlightAmbient(Math.PI / 2, 1, 0)).toBeCloseTo((full + moonlightAmbient(Math.PI, 1, 0)) / 2);
    expect(moonlightAmbient(0, 0, 0)).toBe(0);
    expect(moonlightAmbient(0, 1, 1)).toBeCloseTo(full * 0.2);
  });

  it("projects the dipped beam onto reflectors beyond the diffuse beam range", () => {
    const reflection = new RoadReflection();
    const material = new THREE.MeshStandardMaterial();
    const mask = new THREE.Texture();
    const map = headlampProjection("low");
    reflection.apply(material, 3, mask);
    const shader = {
      uniforms: {},
      vertexShader: "#include <common>\n#include <project_vertex>",
      fragmentShader: "#include <common>\n#include <emissivemap_fragment>",
    } as Parameters<typeof material.onBeforeCompile>[0];
    material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    const origin = new THREE.Vector3(10, 0.68, 0);
    reflection.update(map, "low", origin, new THREE.Vector3(11, 0.68, 0), 1);
    expect(shader.uniforms.uRetroProjection.value).toBe(map);
    expect(shader.uniforms.uRoadMarkings.value).toBe(mask);
    expect(shader.uniforms.uRetroUp.value.distanceTo(new THREE.Vector3(0, 1, 0))).toBeCloseTo(0);
    const { fade, reach } = REFLECTOR_RANGE.low;
    expect(shader.uniforms.uRetroRange.value.y).toBe(reach);
    const paintReturn = (1 - smoothstep(fade, reach, 110)) * beamTransmission("low", 2.2 / 110, -0.68 / 110);
    expect(paintReturn).toBeGreaterThan(0.1);
    expect(shader.fragmentShader).toContain("smoothstep(0.94, 0.997, alignment)");
    reflection.turnOff();
    expect(shader.uniforms.uRetroPower.value).toBe(0);
    map.dispose();
    mask.dispose();
    material.dispose();
  });

  it("concentrates low beam at 10–35 m and fades smoothly through 70–80 m", () => {
    // Flat road below a 68 cm lamp, with Three's spotlight attenuation and surface incidence.
    const illumination = (beam: Beam, along: number, side = 0) => {
      const height = 0.68;
      const distance = Math.hypot(along, side, height);
      const { reach, intensity } = BEAM_PROFILES[beam];
      const cone = smoothstep(Math.cos(BEAM_ANGLE), Math.cos(BEAM_ANGLE * (1 - BEAM_PENUMBRA)), along / distance);
      const range = Math.max(0, 1 - (distance / reach) ** 4) ** 2 / distance ** BEAM_DECAY;
      return intensity * beamTransmission(beam, side / along, -height / along) * cone * range * height / distance;
    };
    const hot = illumination("low", 20);
    expect(hot).toBeGreaterThan(5);
    expect(illumination("low", 5)).toBeGreaterThan(hot * 0.15);
    for (const metres of [10, 15, 25, 35]) {
      expect(illumination("low", metres, -1.8)).toBeGreaterThan(hot * 0.45);
      expect(illumination("low", metres, 1.8)).toBeGreaterThan(hot * 0.45);
    }
    const near = [5, 8, 10, 15, 20].map((metres) => illumination("low", metres));
    for (const value of near) expect(value).toBeGreaterThan(hot * 0.5);
    for (let i = 1; i < near.length; i++) expect(Math.abs(near[i] - near[i - 1])).toBeLessThan(hot * 0.8);
    expect(illumination("low", 8, -1.8)).toBeGreaterThan(hot * 0.35);
    expect(illumination("low", 8, 1.8)).toBeGreaterThan(hot * 0.35);
    expect(illumination("high", 8)).toBeGreaterThan(hot * 0.5);
    const tail = [35, 50, 65, 70, 75, 80, 82].map((metres) => illumination("low", metres));
    for (let i = 1; i < tail.length; i++) expect(tail[i]).toBeLessThan(tail[i - 1]);
    expect(tail[3]).toBeGreaterThan(hot * 0.02);
    expect(tail[5]).toBeLessThan(hot * 0.01);
    expect(tail[6]).toBe(0);
    expect(illumination("low", 25, 6)).toBeGreaterThan(hot * 0.35);
    expect(illumination("high", 25)).toBeGreaterThan(illumination("low", 25) * 1.5);
    expect(illumination("high", 25, 9)).toBeGreaterThan(illumination("low", 25, 9) * 3);
    expect(illumination("high", 80)).toBeGreaterThan(hot * 0.15);
    expect(illumination("high", 140)).toBeGreaterThan(illumination("high", 150));
    expect(illumination("high", 150)).toBeGreaterThan(0.002);
    expect(illumination("high", 156)).toBe(0);
  });

  it("keeps the tail pool on asphalt, behind the car, and separate from headlight projection", () => {
    const reflection = new RoadReflection();
    const asphalt = new THREE.MeshStandardMaterial();
    const stud = new THREE.MeshStandardMaterial();
    const markings = new THREE.Texture();
    reflection.apply(asphalt, 3, markings);
    reflection.apply(stud, 5);
    const compile = (material: THREE.Material) => {
      const shader = {
        uniforms: {}, vertexShader: "#include <common>",
        fragmentShader: "#include <common>\n#include <emissivemap_fragment>",
      } as Parameters<typeof material.onBeforeCompile>[0];
      material.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
      return shader;
    };
    const road = compile(asphalt);
    expect(compile(stud).uniforms.uTailPool).toBeUndefined();
    expect(compile(stud).fragmentShader).toContain("retroGain = min(retroGain, 1.6)");
    expect(road.fragmentShader).not.toContain("min(retroGain");
    expect(road.fragmentShader).toContain("1.0 - texture2D(uRoadMarkings");
    expect(road.fragmentShader).toContain("vec2(0.42, 0.34)");
    expect(road.fragmentShader).toContain("smoothstep(0.6, 1.0, radius)");
    expect(road.fragmentShader).toContain("falloff * falloff * heightFade * asphalt");
    const position = new THREE.Vector3(10, 5, 20);
    reflection.updateTail(position, Math.PI / 2, 4, 1, 0);
    const pool = road.uniforms.uTailPool.value;
    expect(pool.x).toBeCloseTo(10);
    expect(pool.y).toBe(5);
    expect(pool.z).toBeCloseTo(17.1);
    const running = pool.w;
    expect(running).toBeGreaterThan(0);
    expect(running).toBeLessThan(0.01);
    reflection.turnOff();
    expect(pool.w).toBe(running);
    reflection.updateTail(position, Math.PI / 2, 4, 1, 1);
    expect(pool.w).toBeGreaterThan(running * 5);
    expect(pool.w).toBeLessThan(0.07);
    reflection.updateTail(position, Math.PI / 2, 4, 0, 0);
    expect(pool.w).toBe(0);
  });

  it("builds a marking-only mask so tail glow cannot run along the road edges", () => {
    const fillColors: string[] = [];
    const context = {
      fillStyle: "",
      fillRect(this: { fillStyle: string }) { fillColors.push(this.fillStyle); },
    } as unknown as CanvasRenderingContext2D;
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => context,
    } as unknown as HTMLCanvasElement;
    vi.stubGlobal("document", { createElement: () => canvas });
    try {
      const mask = roadMarkingMask(4, false, false);
      expect(fillColors[0]).toBe("#000");
      expect(fillColors.slice(1)).toEqual(["#fff", "#fff", "#fff"]);
      expect(mask.image).toBe(canvas);
      mask.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("skips beam updates and removes the spotlight and target in daylight or with lamps off", () => {
    const scene = new THREE.Scene();
    const beamLight = new THREE.SpotLight();
    const beamMaps = { low: headlampProjection("low"), high: headlampProjection("high") };
    const body = new THREE.Group();
    const transform = vi.spyOn(body, "localToWorld");
    const light = { elevation: -15, night: 1, wet: 0 };
    const reverseLens = new THREE.MeshStandardMaterial({ emissive: 0xffffff, emissiveIntensity: 0 });
    const { state: cruise } = sceneStub({
      scene, beamLight, beamMaps, beamOrigin: new THREE.Vector3(1, 0.68, 0),
      car: { body, length: 4, head: { emissiveIntensity: 0 }, tail: { emissiveIntensity: 0 }, reverseLenses: [reverseLens] },
      carRoot: new THREE.Group(), reflections: new CarReflections(),
      atmo: { light, shafts: { direction: new THREE.Vector3(0, 1, 0), color: new THREE.Color(), strength: 0 } }, post: { air: new ScatterInputs() },
      nightRoad: { update() {}, lampStrength() { return 0.5; } }, weather: FIXED_WEATHER.clear,
      world: { roadReflection: new RoadReflection() },
      headlights: "on", beam: "low", body: { s: 0 }, applied: { yaw: 0, tiltP: 0 },
    });
    const drive = { ignition: true, brake: 0, reverse: false } as Drive;

    cruise.updateLights(drive);
    expect(transform).toHaveBeenCalledTimes(1);
    expect(scene.children).toEqual([beamLight, beamLight.target]);
    expect(beamLight.castShadow).toBe(false);
    expect(reverseLens.emissiveIntensity).toBe(0);
    expect(cruise.reflections.streetStrength.value).toBe(0.5);

    Object.assign(light, { elevation: 40, night: 0 });
    cruise.beam = "high";
    drive.reverse = true;
    cruise.updateLights(drive);
    expect(transform).toHaveBeenCalledTimes(1);
    expect(scene.children).toHaveLength(0);
    expect(cruise.car.head.emissiveIntensity).toBeGreaterThan(0.05);
    expect(beamLight.map).toBe(beamMaps.low);
    expect(reverseLens.emissiveIntensity).toBeGreaterThan(0);
    expect(cruise.reflections.streetStrength.value).toBe(0);

    Object.assign(light, { elevation: -15, night: 1 });
    cruise.updateLights(drive);
    expect(transform).toHaveBeenCalledTimes(2);
    expect(beamLight.map).toBe(beamMaps.high);
    cruise.headlights = "off";
    cruise.updateLights(drive);
    expect(transform).toHaveBeenCalledTimes(2);
    expect(scene.children).toHaveLength(0);
    drive.ignition = false;
    cruise.updateLights(drive);
    expect(reverseLens.emissiveIntensity).toBe(0);
    beamMaps.low.dispose();
    beamMaps.high.dispose();
  });

  it("projects a soft dipped cutoff with a kerb-side step and wider high beam", () => {
    const below = beamTransmission("low", 0, -0.025);
    const cutoff = beamTransmission("low", 0, 0);
    expect(cutoff).toBeGreaterThan(0);
    expect(cutoff).toBeLessThan(below * 0.2);
    expect(beamTransmission("low", 0.13, 0)).toBeGreaterThan(beamTransmission("low", -0.13, 0) * 3);
    expect(beamTransmission("low", 0.13, 0.02)).toBe(0);
    expect(beamTransmission("high", 0.13, 0.02)).toBeGreaterThan(0.2);

    for (const beam of ["low", "high"] as const) {
      const texture = headlampProjection(beam);
      const { data, width, height } = texture.image;
      const extent = Math.tan(BEAM_ANGLE);
      const sample = (right: number, up: number) => {
        const x = Math.floor((right / extent + 1) * width / 2);
        const y = Math.floor((up / extent + 1) * height / 2);
        return THREE.DataUtils.fromHalfFloat(data[(y * width + x) * 4]);
      };
      expect(sample(0, -0.035)).toBeCloseTo(beamTransmission(beam, 0, -0.035), 1);
      expect(sample(-0.7, -0.035)).toBe(0);
      expect(sample(0.7, -0.035)).toBe(0);
      expect(sample(0, -0.7)).toBe(0);
      expect(sample(0, 0.7)).toBe(0);
      expect(texture.magFilter).toBe(THREE.LinearFilter);
      texture.dispose();
    }
  });

  it("instances bounded street lamps with no per-pole lights and extinguishes pools by day", () => {
    const lamps = new NightRoad(new Landscape(42));
    lamps.update(1500, 1);
    expect(lamps.group.children).toHaveLength(6);
    for (const child of lamps.group.children.slice(0, 3)) {
      expect(child).toBeInstanceOf(THREE.InstancedMesh);
      expect((child as THREE.InstancedMesh).count).toBeGreaterThan(0);
      expect((child as THREE.InstancedMesh).count).toBeLessThanOrEqual(28);
    }
    const heads = lamps.group.children[2] as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(heads.material.emissiveIntensity).toBe(3);
    const anchor = new THREE.Vector3().fromArray(heads.instanceMatrix.array, 12);
    const direction = new THREE.Vector3();
    expect(lamps.lampStrength(anchor.clone().add(new THREE.Vector3(0, -6, 0)), direction)).toBeGreaterThan(0.7);
    expect(direction.toArray()).toEqual([0, 1, 0]);
    expect(lamps.lampStrength(anchor.clone().addScalar(50_000), direction)).toBe(0);
    lamps.update(1500, 0);
    expect(heads.material.emissiveIntensity).toBe(0);
    expect(lamps.group.children[3].visible).toBe(false);
    lamps.dispose();
  });

  it("buffers studs in one instanced mesh on bends and bridges and reuses it within the cell", () => {
    const land = new Landscape(42);
    const lamps = new NightRoad(land);
    const studs = lamps.group.getObjectByName("centre line studs") as THREE.InstancedMesh;
    const hills = land.hills.bind(land);
    const support = land.supportHeight.bind(land);
    const position = new THREE.Vector3();
    const matrix = new THREE.Matrix4();
    let onBend = false;
    let onBridge = false;
    for (const s of [1500, 4600, 7200, 10500, 12500]) {
      lamps.update(s, 1, true);
      const expected = [];
      const base = Math.floor(s / 32) * 32;
      for (let distance = base - 32; distance < base + 256; distance += 8) {
        const p = land.road.at(distance);
        const bend = Math.abs(p.curvature) > 1 / 350;
        const bridge = bridgeAt(p, hills, support);
        if (bend || bridge) expected.push(p);
        onBend ||= bend && !bridge;
        onBridge ||= bridge && !bend;
      }
      expect(studs.count).toBe(expected.length);
      expect(studs.visible).toBe(expected.length > 0);
      for (let i = 0; i < studs.count; i++) {
        studs.getMatrixAt(i, matrix);
        position.setFromMatrixPosition(matrix).add(studs.position);
        expect(position.x).toBeCloseTo(expected[i].x);
        expect(position.y).toBeCloseTo(expected[i].y + 0.014);
        expect(position.z).toBeCloseTo(expected[i].z);
      }
      const version = studs.instanceMatrix.version;
      lamps.update(s + 1, 1, true);
      expect(studs.instanceMatrix.version).toBe(version);
      lamps.update(s + 1, 1);
      expect(studs.visible).toBe(false);
    }
    expect(onBend && onBridge).toBe(true);
    lamps.dispose();
  }, 60_000);
  it("bounds streetlight pool triangles and clips fragments near the eye", () => {
    const lamps = new NightRoad(new Landscape(7));
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    const mesh = lamps.group.children[3] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
    const geometry = mesh.geometry, position = geometry.attributes.position, index = geometry.index!;
    for (const s of [0, 1500, 4600, 7200, 10500, 12500]) {
      lamps.update(s, 1);
      for (let i = 0; i < geometry.drawRange.count; i += 3) for (let edge = 0; edge < 3; edge++) {
        a.fromBufferAttribute(position, index.getX(i + edge));
        b.fromBufferAttribute(position, index.getX(i + (edge + 1) % 3));
        expect(a.distanceTo(b)).toBeLessThan(18);
      }
    }
    expect(mesh.material.depthWrite).toBe(false);
    // additive colour, leaving the glow mark under it alone
    expect([mesh.material.blending, mesh.material.blendDst, mesh.material.blendDstAlpha]).toEqual([THREE.CustomBlending, THREE.OneFactor, THREE.OneFactor]);
    expect(mesh.material.fragmentShader).toContain("if(vDepth<0.5) discard");
    lamps.dispose();
  }, 60_000);

  it("eases the eyes open slowly after a lit stretch and closes quickly under a lamp", () => {
    let g = 1;
    for (let i = 0; i < 60; i++) g = adaptGlare(g, 0, 1 / 60);
    expect(g).toBeGreaterThan(0.5);
    expect(g).toBeLessThan(1);
    let h = 0;
    for (let i = 0; i < 60; i++) h = adaptGlare(h, 1, 1 / 60);
    expect(h).toBeGreaterThan(0.85);
    expect(adaptGlare(0.3, 0.3, 0.1)).toBe(0.3);
  });

  it("places village glow, windows and farm lights only at night and within capacity", () => {
    const land = new Landscape(42);
    land.road.ensure(5000);
    const village = { id: "v", name: "x", kind: "Village" as const, s: 1200, elevation: 10, x: 0, z: 0, heading: 0 };
    const lights = new DistantLights(land);
    lights.update(900, 0, [village], 720, 60);
    expect(lights.points.visible).toBe(false);
    lights.update(900, 1, [village], 720, 60);
    expect(lights.points.visible).toBe(true);
    const count = lights.points.geometry.drawRange.count;
    expect(count).toBeGreaterThan(1);
    expect(count).toBeLessThanOrEqual(64);
    const rgb = lights.points.geometry.getAttribute("color").array;
    let cool = 0;
    for (let i = 0; i < count; i++) if (rgb[i * 3 + 2] > rgb[i * 3]) cool++;
    expect(cool).toBeLessThanOrEqual(Math.ceil(count / 8));
    expect(cool).toBeLessThan(count);
    const { fragmentShader, vertexShader } = lights.points.material;
    expect(fragmentShader).toContain("discard");
    expect(fragmentShader).toContain("exp(");
    expect(vertexShader).toMatch(/clamp\(px,4\.0/);
    lights.dispose();
  });
});

describe("transparent pass count", () => {
  it("draws additive glow and the cloud layer in a single pass", () => {
    const lamps = new NightRoad(new Landscape(42));
    const meshes: THREE.Mesh[] = [];
    lamps.group.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
    const glow = meshes.filter((m) => (m.material as THREE.Material).transparent);
    expect(glow.length).toBe(2);
    for (const m of glow) expect((m.material as THREE.Material).forceSinglePass).toBe(true);
    expect(roadGlow(0xffffff).forceSinglePass).toBe(true);
    expect(lampHaze(0xffffff).forceSinglePass).toBe(true);
  });

  it("draws the additive glows after the lake, however their bounds sort", () => {
    const land = new Landscape(42);
    const lamps = new NightRoad(land);
    const lights = new DistantLights(land);
    const lake = new THREE.Mesh(); // the water keeps the default order
    for (const glow of lamps.group.children.filter((o) => ((o as THREE.Mesh).material as THREE.Material).transparent)) {
      expect(glow.renderOrder).toBeGreaterThan(lake.renderOrder);
    }
    expect(lights.points.renderOrder).toBeGreaterThan(lake.renderOrder);
    lamps.dispose();
    lights.dispose();
  });
});
