import { describe, expect, it } from "vitest";
import { GpuTimer } from "../components/cruise/gpuTimer";

function fakeGl(ready: () => boolean, disjoint = () => false) {
  let n = 0;
  const results = new Map<object, number>();
  const gl = {
    QUERY_RESULT_AVAILABLE: 1,
    QUERY_RESULT: 2,
    getExtension: () => ({ TIME_ELAPSED_EXT: 10, GPU_DISJOINT_EXT: 11 }),
    createQuery: () => { const q = {}; results.set(q, 2_000_000 * ++n); return q; },
    beginQuery() {}, endQuery() {}, deleteQuery() {},
    getQueryParameter: (q: object, p: number) => (p === 1 ? ready() : results.get(q)),
    getParameter: () => disjoint(),
  };
  return gl as unknown as WebGL2RenderingContext;
}

describe("GpuTimer", () => {
  it("is null without the extension", () => {
    expect(GpuTimer.create({ getExtension: () => null } as unknown as WebGL2RenderingContext)).toBeNull();
  });
  it("reads results frames later, in order", () => {
    let ready = false;
    const t = new GpuTimer(fakeGl(() => ready));
    for (let i = 0; i < 3; i++) { t.begin(); t.end(); }
    expect(t.count).toBe(0);
    ready = true;
    t.begin();
    expect(t.count).toBe(3);
    expect(t.mean()).toBeCloseTo(4);
  });
  it("discards disjoint results and never queues past its slots", () => {
    let dis = true;
    const t = new GpuTimer(fakeGl(() => false, () => dis));
    for (let i = 0; i < 20; i++) { t.begin(); t.end(); }
    expect((t as unknown as { head: number }).head).toBe(8);
    dis = true;
    const u = new GpuTimer(fakeGl(() => true, () => dis));
    u.begin(); u.end(); u.begin();
    expect(u.count).toBe(0);
    expect(u.disjoint).toBe(1);
  });
});
