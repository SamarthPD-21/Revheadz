import { describe, expect, it } from "vitest";
import { BufferAttribute, Color, InstancedBufferGeometry, Vector3 } from "three";
import { SkidMarks } from "../components/cruise/effects";
import { Puffs } from "../components/cruise/particles";
import { Smoke } from "../components/cruise/smoke";

describe("cruise effect pools", () => {
  it("keeps visible skid segments through the ring wrapping", () => {
    const marks = new SkidMarks(2);
    const at = new Vector3();
    const forward = new Vector3(1, 0, 0);
    const color = new Color(0.1, 0.1, 0.1);
    expect(marks.mesh.geometry.drawRange.count).toBe(0);
    for (let i = 0; i < 5; i++) {
      at.x = i;
      marks.lay(0, at, forward, 0.2, 1, color);
      expect(marks.mesh.geometry.drawRange.count).toBe(Math.min(i, 2) * 6);
    }
    expect(marks.mesh.geometry.getAttribute("position").getX(0)).toBe(2);
    marks.dispose();
  });

  it("uploads puffs only while some are alive, plus once to clear the last", () => {
    const puffs = new Puffs(2);
    const alpha = puffs.points.geometry.getAttribute("aAlpha") as BufferAttribute;
    puffs.update(0.1, 1, 720, 60);
    const idle = alpha.version;
    puffs.update(0.1, 1, 720, 60);
    expect(alpha.version).toBe(idle);
    expect(puffs.points.visible).toBe(false);
    puffs.emit(1, 2, 3, 0, 0, 0, 0.2, 1, new Color(), 0.5);
    puffs.update(0.1, 1, 720, 60);
    expect(alpha.version).toBeGreaterThan(idle);
    expect(alpha.getX(0)).toBeGreaterThan(0);
    expect(puffs.points.visible).toBe(true);
    puffs.update(0.2, 1, 720, 60);
    puffs.update(0.1, 1, 720, 60);
    expect(alpha.getX(0)).toBe(0);
    expect(puffs.points.visible).toBe(false);
    const cleared = alpha.version;
    puffs.update(0.1, 1, 720, 60);
    expect(alpha.version).toBe(cleared);
    puffs.emit(4, 5, 6, 0, 0, 0, 1, 1, new Color(), 0.5);
    puffs.update(0.1, 1, 720, 60);
    expect(alpha.version).toBeGreaterThan(cleared);
    expect(alpha.getX(1)).toBeGreaterThan(0);
    expect(puffs.points.visible).toBe(true);
    puffs.dispose();
  });

  it("sends a death that happened off screen to the GPU when the pool shows again", () => {
    const puffs = new Puffs(2);
    const alpha = puffs.points.geometry.getAttribute("aAlpha") as BufferAttribute;
    const nowhere = [{ nx: 1, ny: 0, nz: 0, d: -1000 }];
    puffs.emit(1, 2, 3, 0, 0, 0, 0.2, 1, new Color(), 0.5);
    puffs.update(0.1, 1, 720, 60);
    alpha.clearUpdateRanges();
    const version = alpha.version;
    puffs.update(0.2, 1, 720, 60, nowhere);
    puffs.update(0.1, 1, 720, 60, nowhere);
    expect(alpha.version).toBe(version);
    puffs.emit(4, 5, 6, 0, 0, 0, 1, 1, new Color(), 0.5);
    puffs.update(0.1, 1, 720, 60);
    expect(alpha.updateRanges).toEqual([{ start: 0, count: 2 }]);
    expect(alpha.getX(0)).toBe(0);
    puffs.dispose();
  });

  it("shows off-screen grit and smoke when a paused view turns to them, without ageing them", () => {
    const puffs = new Puffs(2);
    const smoke = new Smoke();
    const alpha = puffs.points.geometry.getAttribute("aAlpha") as BufferAttribute;
    const centre = (smoke.mesh.geometry as InstancedBufferGeometry).getAttribute("iCentre") as BufferAttribute;
    const nowhere = [{ nx: 1, ny: 0, nz: 0, d: -1000 }];
    puffs.emit(1, 2, 3, 0, 0, 0, 1, 1, new Color(), 0.5);
    smoke.emit(1, 2, 3, 0, 0, 0, 1, 1, 0.5, new Color(), 0, 0, 0);
    puffs.update(0.1, 1, 720, 60, nowhere);
    smoke.update(0.1, 0, 0, nowhere);
    expect([puffs.points.visible, smoke.mesh.visible]).toEqual([false, false]);
    const before = [alpha.version, centre.version];
    const faded = alpha.getX(0);
    for (let i = 0; i < 100; i++) {
      puffs.cull();
      smoke.cull();
    }
    expect([puffs.points.visible, smoke.mesh.visible]).toEqual([true, true]);
    // sent once, however many paused frames follow
    expect([alpha.version, centre.version]).toEqual(before.map((v) => v + 1));
    expect(alpha.getX(0)).toBe(faded);
    expect((smoke.mesh.geometry as InstancedBufferGeometry).instanceCount).toBe(1);
    puffs.cull(nowhere);
    smoke.cull(nowhere);
    expect([puffs.points.visible, smoke.mesh.visible]).toEqual([false, false]);
    puffs.dispose();
    smoke.dispose();
  });

  it("uploads cleared slots along with the next puff", () => {
    const puffs = new Puffs(3);
    const alpha = puffs.points.geometry.getAttribute("aAlpha") as BufferAttribute;
    puffs.emit(0, 0, 0, 0, 0, 0, 1, 1, new Color(), 0.5);
    puffs.emit(0, 0, 0, 0, 0, 0, 1, 1, new Color(), 0.5);
    puffs.update(0.1, 1, 720, 60);
    alpha.clearUpdateRanges();
    puffs.clear();
    puffs.emit(0, 0, 0, 0, 0, 0, 1, 1, new Color(), 0.5);
    puffs.update(0.1, 1, 720, 60);
    expect(alpha.updateRanges).toEqual([{ start: 0, count: 3 }]);
    puffs.dispose();
  });
});
