import { expect, it } from "vitest";
import { EnvWatch } from "../components/cruise/envWatch";

it("reports hit rate, miss cost and the order keys were reached", () => {
  const w = new EnvWatch();
  w.miss(5, 4);
  w.hit(5);
  w.miss(6, 8);
  w.hit(5);
  const r = w.report();
  expect(r).toMatchObject({ hits: 2, misses: 2, hitRate: 0.5, meanMissMs: 6, worstMissMs: 8, keys: [5, 5, 6, 5] });
});

it("reports nulls before anything happened", () => {
  expect(new EnvWatch().report()).toMatchObject({ hitRate: null, meanMissMs: null });
});
