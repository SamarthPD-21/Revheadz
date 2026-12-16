import { expect, it } from "vitest";
import { tileJob } from "../lib/cruise/tileJob";
import { TileQueue } from "../lib/cruise/tileQueue";
import { TileBuilder } from "../lib/cruise/tileWorker";

const dist = (px: number) => (j: { ix: number }) => Math.abs(j.ix - px);

it("sends the nearest tile first, re-ranks after a reversal, and caps work in flight", () => {
  const q = new TileQueue(2);
  for (const ix of [5, 1, 9, 3]) q.add(tileJob(1, 10, ix, 0));
  q.add(tileJob(1, 10, 5, 0));
  expect(q.pending).toBe(4);
  const a = q.next(dist(0))!, b = q.next(dist(0))!;
  expect([a.job.ix, b.job.ix]).toEqual([1, 3]);
  expect(q.next(dist(0))).toBeNull();
  q.accept(a.id, 1, 10);
  expect(q.next(dist(10))!.job.ix).toBe(9);
});

it("rejects answers that were evicted, dropped, built for another seed or for road not laid", () => {
  const q = new TileQueue(8);
  q.add(tileJob(1, 10, 0, 0));
  q.add(tileJob(1, 10, 1, 0));
  q.add(tileJob(1, 10, 2, 0));
  q.add(tileJob(1, 20, 3, 0));
  const reqs = [0, 1, 2, 3].map(() => q.next(() => 0)!);
  expect(q.accept(reqs[0].id, 1, 20, (j) => j.ix !== 0)).toBeNull();
  expect(q.accept(reqs[1].id, 2, 20)).toBeNull();
  expect(q.accept(reqs[2].id, 1, 20)?.ix).toBe(2);
  expect(q.accept(reqs[2].id, 1, 20)).toBeNull();
  expect(q.accept(reqs[3].id, 1, 10)).toBeNull();
  q.add(tileJob(1, 10, 7, 0));
  q.retain((j) => j.ix !== 7);
  expect(q.pending).toBe(0);
});

it("leaves the built ground untouched by queue order", () => {
  const jobs = [tileJob(21, 40, 0, 0), tileJob(21, 40, 1, 0)];
  const direct = jobs.map((job, id) => new TileBuilder().build({ id, job })!);
  const q = new TileQueue(1);
  jobs.slice().reverse().forEach((j) => q.add(j));
  const builder = new TileBuilder();
  const via: Record<number, Float32Array> = {};
  for (let r = q.next(dist(0)); r; r = q.next(dist(0))) {
    const out = builder.build(r)!;
    via[r.job.ix] = out.hs;
    q.accept(r.id, 21, 40);
  }
  expect(Array.from(via[0])).toEqual(Array.from(direct[0].hs));
  expect(Array.from(via[1])).toEqual(Array.from(direct[1].hs));
}, 60_000);
