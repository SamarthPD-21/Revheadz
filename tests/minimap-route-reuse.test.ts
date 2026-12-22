import { describe, expect, it } from "vitest";
import { CruiseScene } from "../components/cruise/scene";

function fake(s: number) {
  return {
    routeOut: { x: 0, z: 0, yaw: 0, pts: new Float32Array(0), count: 0, from: 0, s: 0 },
    land: { road: { at: (d: number, p: { x: number; z: number; curvature: number }) => Object.assign(p, { x: d, z: -d, curvature: 0.5 }) } },
    world: { barriers: { cell: (i: number) => i & 3 } },
    pt: { x: 0, z: 0, curvature: 0 },
    body: { s, x: 1, z: 2, yaw: 0.3, progress: { boundary: 0 } },
  };
}

describe("minimap route storage", () => {
  it("reuses the record and buffer, and reports only the valid point count", () => {
    const me = fake(1000);
    const route = CruiseScene.prototype.route as (this: unknown, behind?: number, ahead?: number) => { pts: Float32Array; count: number; from: number; x: number };
    const a = route.call(me);
    const buffer = a.pts;
    const count = a.count;
    expect(count).toBe(Math.floor((1600 + 200) / 10) + 1);
    expect(a.pts[4]).toBe(a.from + 10);
    me.body.s = 100;
    const b = route.call(me, 50, 400);
    expect(b).toBe(a);
    expect(b.pts).toBe(buffer);
    expect(b.count).toBe(Math.floor((400 + 50) / 10) + 1);
    expect(b.count).toBeLessThan(count);
    expect(b.from).toBe(50);
  });
});
