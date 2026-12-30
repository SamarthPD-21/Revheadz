import { expect, it } from "vitest";
import { tileJob, tileJobCurrent, tileJobKey } from "../lib/cruise/tileJob";

it("rejects pre-bake terrain keys even when the seed and road match", () => {
  const current = tileJob(5, 100, -1, 0);
  const old = { ...current, terrainVersion: 9 };
  expect(tileJobKey(current)).not.toBe(tileJobKey(old));
  expect(tileJobCurrent(old, 5, 100)).toBe(false);
});
