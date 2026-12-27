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

function countingGl() {
  const state = { created: 0, deleted: 0, ready: false, disjoint: false, ns: 2_000_000 };
  const gl = {
    QUERY_RESULT_AVAILABLE: 1,
    QUERY_RESULT: 2,
    getExtension: () => ({ TIME_ELAPSED_EXT: 10, GPU_DISJOINT_EXT: 11 }),
    createQuery: () => ({ n: ++state.created }),
    beginQuery() {}, endQuery() {}, deleteQuery() { state.deleted++; },
    getQueryParameter: (_q: object, p: number) => (p === 1 ? state.ready : state.ns),
    getParameter: () => { const d = state.disjoint; state.disjoint = false; return d; },
  };
  return { state, gl: gl as unknown as WebGL2RenderingContext };
}
const frame = (t: GpuTimer) => { t.begin(); t.end(); };

describe("GpuTimer query reuse and reporting", () => {
  it("allocates its queries once and recycles them", () => {
    const { state, gl } = countingGl();
    const t = new GpuTimer(gl);
    state.ready = true;
    for (let i = 0; i < 100; i++) frame(t);
    expect(state.created).toBe(8);
    expect(state.deleted).toBe(0);
    t.dispose();
    expect(state.deleted).toBe(8);
  });

  it("drops every query that was in flight when the GPU was disjoint", () => {
    const { state, gl } = countingGl();
    const t = new GpuTimer(gl);
    frame(t); frame(t); frame(t);
    state.ready = state.disjoint = true;
    frame(t);
    expect(t.count).toBe(0);
    expect(t.disjoint).toBe(3);
    frame(t);
    expect(t.count).toBe(1);
  });

  it("tells no measurement from a measured zero", () => {
    const { state, gl } = countingGl();
    const t = new GpuTimer(gl);
    expect(t.mean()).toBeNull();
    expect(t.percentile(0.95)).toBeNull();
    state.ready = true;
    state.ns = 0;
    frame(t); frame(t);
    expect(t.mean()).toBe(0);
    expect(t.percentile(0.95)).toBe(0);
  });

  it("starts a new capture without counting frames begun before it", () => {
    const { state, gl } = countingGl();
    const t = new GpuTimer(gl);
    frame(t); frame(t);
    t.reset();
    state.ready = true;
    frame(t);
    expect(t.count).toBe(0);
    state.ns = 5_000_000;
    frame(t);
    expect(t.count).toBe(1);
    expect(t.percentile(0.5)).toBe(5);
  });
});

describe("GpuTimer capture frames", () => {
  it("keeps the frames that redrew a capture apart from the steady ones", () => {
    const { state, gl } = countingGl();
    const t = new GpuTimer(gl);
    state.ready = true;
    state.ns = 4_000_000;
    frame(t); frame(t);
    t.begin(); t.end(true);
    state.ns = 9_000_000;
    frame(t);
    expect(t.samplesOf(true)).toBe(1);
    expect(t.samplesOf(false)).toBe(2);
    expect(t.percentile(0.95, true)).toBe(9);
    expect(t.percentile(0.95, false)).toBe(4);
  });

  it("has no capture figures where no frame redrew one", () => {
    const { state, gl } = countingGl();
    const t = new GpuTimer(gl);
    state.ready = true;
    frame(t); frame(t);
    expect(t.samplesOf(true)).toBe(0);
    expect(t.percentile(0.5, true)).toBeNull();
  });
});
