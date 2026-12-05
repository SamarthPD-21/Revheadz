import { describe, expect, it } from "vitest";
import { BufferAttribute, Color, Vector3 } from "three";
import { SkidMarks } from "../components/cruise/effects";
import { Puffs } from "../components/cruise/particles";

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
    expect(puffs.points.visible).toBe(true);
    puffs.emit(1, 2, 3, 0, 0, 0, 0.2, 1, new Color(), 0.5);
    puffs.update(0.1, 1, 720, 60);
    expect(alpha.version).toBeGreaterThan(idle);
    expect(alpha.getX(0)).toBeGreaterThan(0);
    puffs.update(0.2, 1, 720, 60);
    puffs.update(0.1, 1, 720, 60);
    expect(alpha.getX(0)).toBe(0);
    const cleared = alpha.version;
    puffs.update(0.1, 1, 720, 60);
    expect(alpha.version).toBe(cleared);
    puffs.emit(4, 5, 6, 0, 0, 0, 1, 1, new Color(), 0.5);
    puffs.update(0.1, 1, 720, 60);
    expect(alpha.version).toBeGreaterThan(cleared);
    expect(alpha.getX(1)).toBeGreaterThan(0);
    puffs.dispose();
  });
});
