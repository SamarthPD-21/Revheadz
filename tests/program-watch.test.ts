import { describe, expect, it } from "vitest";
import { ProgramWatch, type ProgramLike } from "../components/cruise/programWatch";

const prog = (id: number, name = "p"): ProgramLike => ({ id, name, cacheKey: `k${id}` });

describe("ProgramWatch", () => {
  it("ignores programs built before the baseline", () => {
    const w = new ProgramWatch();
    w.baseline([prog(1), prog(2)]);
    w.poll([prog(1), prog(2)], 5);
    expect(w.late).toEqual([]);
  });
  it("records programs that appear after loading, once each", () => {
    const w = new ProgramWatch();
    const list = [prog(1)];
    w.baseline(list);
    list.push(prog(2, "terrain"));
    w.poll(list, 30);
    w.poll(list, 31);
    expect(w.late).toEqual([{ id: 2, name: "terrain", cacheKey: "k2", frame: 30, afterLoad: true }]);
  });
  it("copes with missing info and a program list that shrinks", () => {
    const w = new ProgramWatch();
    w.baseline(undefined);
    w.poll([prog(1)], 1);
    w.poll([], 2);
    w.poll([prog(1)], 3);
    expect(w.late.map((p) => p.id)).toEqual([1]);
  });
});
