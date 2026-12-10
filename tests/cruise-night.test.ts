import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { headlightsOn, moonPhase, toggleHeadlights } from "../lib/cruise/headlights";
import { DEFAULTS } from "../components/cruise/settings";
import { FIXED_WEATHER, weatherAt } from "../lib/cruise/forecast";
import { HeadlampRoadGlow } from "../components/cruise/carLighting";
import { NightRoad } from "../components/cruise/nightRoad";
import { Landscape } from "../lib/cruise/terrain";

describe("night driving", () => {
  it("defaults old settings to automatic low beams", () => {
    const restored = { ...DEFAULTS, ...{ hour: 12, weather: "clear" } };
    expect(restored.headlights).toBe("auto");
    expect(restored.beam).toBe("low");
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

  it("reuses the road glow buffer across grade, bank and beam changes", () => {
    const land = new Landscape(42);
    const glow = new HeadlampRoadGlow();
    const buffer = glow.mesh.geometry.attributes.position;
    glow.update(land.road, 1500, 0, 0, 0, true, false);
    const p = land.road.at(1500);
    expect(buffer.getY(32 * 6 + 2)).toBeCloseTo(p.y + (p.bank ?? 0) * (p.halfWidth ?? 4.2) + 0.035);
    glow.update(land.road, 1550, 0, 0, Math.PI, true, true);
    expect(glow.mesh.geometry.attributes.position).toBe(buffer);
    expect(glow.material.uniforms.reach.value).toBe(90);
    expect(glow.material.uniforms.direction.value.x).toBeCloseTo(-1);
    glow.update(land.road, 1550, 0, 0, 0, false, false);
    expect(glow.mesh.visible).toBe(false);
    glow.dispose();
  });

  it("instances bounded street lamps with no per-pole lights and extinguishes pools by day", () => {
    const lamps = new NightRoad(new Landscape(42));
    lamps.update(1500, 1);
    expect(lamps.group.children).toHaveLength(4);
    for (const child of lamps.group.children.slice(0, 3)) {
      expect(child).toBeInstanceOf(THREE.InstancedMesh);
      expect((child as THREE.InstancedMesh).count).toBeGreaterThan(0);
      expect((child as THREE.InstancedMesh).count).toBeLessThanOrEqual(28);
    }
    const heads = lamps.group.children[2] as THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    expect(heads.material.emissiveIntensity).toBe(3);
    lamps.update(1500, 0);
    expect(heads.material.emissiveIntensity).toBe(0);
    expect(lamps.group.children[3].visible).toBe(false);
    lamps.dispose();
  });
  it("bounds every glow triangle and clips fragments near the eye in every direction", () => {
    const land = new Landscape(7), glow = new HeadlampRoadGlow(), lamps = new NightRoad(land);
    const a = new THREE.Vector3(), b = new THREE.Vector3();
    for (const s of [0, 1500, 4600, 7200, 10500, 12500]) {
      const p = land.road.at(s);
      for (const yaw of [p.heading, p.heading + Math.PI, p.heading + Math.PI / 2]) {
        glow.update(land.road, s, p.x, p.z, yaw, true, true);
        lamps.update(s, 1);
        for (const mesh of [glow.mesh, lamps.group.children[3] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>]) {
          const geometry = mesh.geometry, position = geometry.attributes.position, index = geometry.index!;
          const count = Math.min(index.count, geometry.drawRange.count);
          for (let i = 0; i < count; i += 3) for (let edge = 0; edge < 3; edge++) {
            a.fromBufferAttribute(position, index.getX(i + edge));
            b.fromBufferAttribute(position, index.getX(i + (edge + 1) % 3));
            expect(a.distanceTo(b)).toBeLessThan(18);
          }
          expect(mesh.material.depthWrite).toBe(false);
          expect(mesh.material.blending).toBe(THREE.AdditiveBlending);
          expect(mesh.material.fragmentShader).toContain("if(vDepth<0.5) discard");
        }
      }
    }
    glow.dispose(); lamps.dispose();
  }, 60_000);

});
