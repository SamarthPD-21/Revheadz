import { Color, Vector3 } from "three";
import { expect, it } from "vitest";
import { SkidMarks } from "../components/cruise/effects";
import { Puffs } from "../components/cruise/particles";
import { Smoke } from "../components/cruise/smoke";
import { roadHalfAt } from "../lib/cruise/road";
import { classify, contact, dirt, emission, grass, gravel, road, sand, snow, water } from "../lib/cruise/surfaceContact";
import { driveRig } from "./driveRig";

const half = roadHalfAt(2500);
const ground = { s: 2500, d: half + 8, y: 20, road: false, dry: 1, depth: 0 };
function sample(edge: number, dry = 1, y = 20) {
  return classify(contact(), { ...ground, d: half + edge, dry, y }, false, 0);
}

it("distinguishes the verge, beach and inland ground with water above winter", () => {
  expect(sample(0.3).material).toBe(road);
  expect(sample(1.5).material).toBe(gravel);
  expect(sample(5).material).toBe(dirt);
  expect(sample(5, 0).material).toBe(grass);
  expect(sample(1.5, 0, 0.7).material).toBe(sand);
  expect(sand.drag).toBeGreaterThan(gravel.drag);
  expect(classify(contact(), { ...ground, depth: 0.05 }, true, 0.18).material).toBe(snow);
  expect(classify(contact(), { ...ground, depth: 0.051 }, true, 0.18).material).toBe(water);
  expect(classify(contact(), ground, true, 0.18).mu).toBeLessThan(sample(1.5).mu);
});

it("crossfades grip, resistance and tyre noise through the shoulder and dry ground", () => {
  const middle = sample(0.7);
  expect(middle.drag).toBeCloseTo(gravel.drag / 2);
  expect(middle.mu).toBeCloseTo((1 + sample(1.5).mu) / 2);
  for (const key of ["gain", "hz", "attack", "drag", "mu"] as const) {
    expect(sample(8, 0.6499999)[key]).toBeCloseTo(sample(8, 0.6500001)[key], 2);
    expect(sample(0.6999999)[key]).toBeCloseTo(sample(0.7000001)[key], 2);
  }
});

it("weights split contacts by supported load and ignores lifted wheels", () => {
  const { state } = driveRig({ car: "hot_hatch", seed: 3, hz: 60, startS: 2500 });
  const body = state.body;
  const { surfaces, load } = body.contacts;
  load.set([1000, 3000, 0, 0]);
  Object.assign(surfaces[0].footing, ground, { road: true });
  Object.assign(surfaces[1].footing, ground, { y: 0.7 });
  expect(body.surface.drag).toBeCloseTo(0.75 * sand.drag);
  expect(body.surface.gain).toBeCloseTo(0.75 * sand.gain);
  load.set([4000, 0, 0, 0]);
  expect(body.surface.drag).toBe(0);
}, 60_000);

it("pulls the hatch back onto the road from a gravel start", () => {
  const rig = driveRig({ car: "hot_hatch", seed: 3, hz: 60, startS: 2500, lane: half + 1.3, turned: -0.4 });
  rig.frame({});
  expect(rig.scene.surface.drag).toBeGreaterThan(0);
  rig.run(13, () => ({ throttle: 1 }));
  expect(rig.sim.state.speedKmh).toBeGreaterThan(10);
  expect(rig.scene.surface.drag).toBe(0);
}, 60_000);

it("suppresses airborne and wet dust while reserving separate emission budgets", () => {
  expect(emission(1, true, 0, sand)).toBe(0);
  expect(emission(0, false, 0, gravel)).toBe(0);
  expect(emission(1, false, 0.8, dirt)).toBe(0);
  expect(emission(1, false, 1, water)).toBe(1);
  const pool = new Smoke();
  pool.setTier("ultra");
  expect(pool.spend(0, 0.75, 1)).toBe(0);
  expect(pool.spendExhaust(0, 0.75, 1)).toBe(0);
  expect(pool.spendSurface(0, 100, 1)).toBe(4);
  expect(pool.spend(0, 0.25, 1)).toBe(1);
  expect(pool.spendExhaust(0, 0.25, 1)).toBe(1);
  pool.dispose();
});

it("keeps grit above its floor and expires it", () => {
  const pool = new Puffs(1);
  pool.emit(0, 1.01, 0, 0, -2, 0, 0.5, 0.05, new Color(), 1, 9.81, 0.32, 1);
  const attrs = pool.points.geometry.attributes;
  pool.update(0.1, 1, 600, 60);
  expect(attrs.position.getY(0)).toBeGreaterThanOrEqual(1);
  expect(attrs.aAlpha.getX(0)).toBeGreaterThan(0);
  pool.update(0.5, 1, 600, 60);
  expect(attrs.aAlpha.getX(0)).toBe(0);
  pool.dispose();
});

it("rolls the track ring, passes fade times to the shader and breaks ribbons", () => {
  const tracks = new SkidMarks(2);
  tracks.setTier("high");
  const geometry = tracks.mesh.geometry;
  const lay = (x: number) => tracks.lay(0, new Vector3(x, 0, 0), new Vector3(1, 0, 0), 0.2, 0.3, new Color(), sand.id, sand.track);
  lay(0); lay(1); lay(2);
  tracks.setTime(5);
  lay(3);
  expect(geometry.drawRange.count).toBe(12);
  const attr = geometry.attributes.aTrack;
  expect([attr.getX(0), attr.getY(0), attr.getZ(0)]).toEqual([5, sand.track, sand.id]);
  const shader = { uniforms: {} as Record<string, { value: number }>, vertexShader: "#include <begin_vertex>", fragmentShader: "#include <color_fragment>" };
  tracks.mesh.material.onBeforeCompile(shader as never, null as never);
  tracks.setTime(5 + sand.track);
  expect(shader.uniforms.uTime.value).toBe(attr.getX(0) + attr.getY(0));
  expect(shader.fragmentShader).toContain("1.0 - smoothstep");
  tracks.clear();
  lay(1); lay(50); tracks.lift(0); lay(51);
  expect(geometry.drawRange.count).toBe(0);
  tracks.dispose();
});
