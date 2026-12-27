import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLUSTER_HOLD_MS,
  CLUSTER_WARNING_HOLD_MS,
  GRIP_MS,
  HudWriter,
  LAMP_HOLD_MS,
  type ClusterSample,
  type GripSample,
  type HudElements,
  type MapOptions,
  type MapScene,
} from "../components/cruise/hudWriter";
import { drawMinimap } from "../components/cruise/minimap";

vi.mock("../components/cruise/minimap", () => ({
  drawMinimap: vi.fn(),
  minimapScratch: () => ({ x: new Float32Array(0), y: new Float32Array(0) }),
}));

let writes = 0;

class FakeElement {
  readonly children: FakeElement[];
  readonly dataset: Record<string, string>;
  readonly lit = new Set<string>();
  readonly classList = {
    contains: (name: string) => this.lit.has(name),
    toggle: (name: string, on: boolean) => {
      writes++;
      if (on) this.lit.add(name);
      else this.lit.delete(name);
      return on;
    },
  };
  private text = "";

  constructor(children: FakeElement[] = [], data: Record<string, string> = {}) {
    this.children = children;
    this.dataset = new Proxy(data, {
      set: (target, key: string, value: string) => {
        writes++;
        target[key] = value;
        return true;
      },
    });
  }
  get firstChild() { return this.children[0] ?? null; }
  get lastElementChild() { return this.children[this.children.length - 1] ?? null; }
  get textContent() { return this.text; }
  set textContent(value: string) {
    writes++;
    this.text = value;
  }
}

const warningBanner = () => new FakeElement([new FakeElement(), new FakeElement()], { kind: "" });
const gripReadout = () => new FakeElement([new FakeElement(), new FakeElement(), new FakeElement([new FakeElement(), new FakeElement(), new FakeElement()])]);

function setup(present: { warning?: FakeElement; map?: object; grip?: FakeElement }) {
  const elements: HudElements = {
    warning: () => (present.warning ?? null) as unknown as HTMLElement | null,
    map: () => (present.map ?? null) as HTMLCanvasElement | null,
    grip: () => (present.grip ?? null) as unknown as HTMLElement | null,
  };
  return new HudWriter(elements);
}

const gripSample = (over: Partial<GripSample> = {}): GripSample => ({
  surface: { name: "Tarmac", factor: 1 }, wheelspin: 0, slide: 0, locked: false, abs: false, tc: true, stability: false, ...over,
});

const clusterSample = (over: Partial<ClusterSample> = {}): ClusterSample => ({
  running: true, throttle: 0, brake: 0, speedKmh: 0, rpm: 900, limiterRpm: 7000, slide: 0, wheelspin: 0, locked: false, stability: false, ...over,
});

const route = { x: 0, z: 0, yaw: 0, pts: new Float32Array(0), count: 0, from: 0, s: 0 };

function mapScene(over: Partial<MapScene> = {}) {
  return {
    paused: false, s: 100, journeyOnRoad: true,
    timings: { start: vi.fn(() => 7), end: vi.fn() },
    journeyScenery: { update: vi.fn(), landmarks: [] },
    route: vi.fn(() => route),
    ...over,
  };
}

const options = (over: Partial<MapOptions> = {}): MapOptions => ({ accent: "#fff", reverse: false, previousS: 99, ...over });

beforeEach(() => {
  writes = 0;
  vi.mocked(drawMinimap).mockClear();
});

describe("warning banner", () => {
  it.each([
    ["closed", "Road closed behind you. Turn around"],
    ["wrong-way", "Wrong way. Turn around"],
  ] as const)("shows the %s text once, then clears it", (kind, text) => {
    const el = warningBanner();
    const hud = setup({ warning: el });
    hud.warning(kind);
    expect(el.dataset.kind).toBe(kind);
    expect(el.lastElementChild!.textContent).toBe(text);
    expect(writes).toBe(2);
    hud.warning(kind);
    expect(writes).toBe(2);
    hud.warning(null);
    expect(el.dataset.kind).toBe("");
    expect(el.lastElementChild!.textContent).toBe("");
  });

  it("writes nothing while there is no warning", () => {
    setup({ warning: warningBanner() }).warning(null);
    expect(writes).toBe(0);
  });

  it("fills in an element that has replaced the last one", () => {
    const present = { warning: warningBanner() };
    const hud = setup(present);
    hud.warning("closed");
    present.warning = warningBanner();
    hud.warning("closed");
    expect(present.warning.lastElementChild!.textContent).toBe("Road closed behind you. Turn around");
  });
});

describe("map", () => {
  it("draws only once more than 66 ms have passed", () => {
    const hud = setup({ map: {} });
    const scene = mapScene();
    hud.map(1000, scene, options());
    hud.map(1066, scene, options());
    expect(drawMinimap).toHaveBeenCalledTimes(1);
    expect(scene.route).toHaveBeenCalledTimes(1);
    expect(scene.journeyScenery.update).toHaveBeenCalledTimes(1);
    hud.map(1067, scene, options());
    expect(drawMinimap).toHaveBeenCalledTimes(2);
  });

  it("prepares the landmarks in a timed slice and passes the map what it draws", () => {
    const canvas = {};
    const scene = mapScene();
    setup({ map: canvas }).map(1000, scene, options({ accent: "#f00" }));
    expect(scene.journeyScenery.update).toHaveBeenCalledWith(100, 0.5);
    expect(scene.timings.end).toHaveBeenCalledWith("landmarks", 7);
    const call = vi.mocked(drawMinimap).mock.calls[0];
    expect(call[0]).toBe(canvas);
    expect(call[1]).toBe(route);
    expect(call[2]).toBe("#f00");
    expect(call[3]).toBe(scene.journeyScenery.landmarks);
    expect(call[4]).toBe(true);
  });

  it.each([
    ["paused", { paused: true }, {}],
    ["in reverse", {}, { reverse: true }],
    ["off the road", { journeyOnRoad: false }, {}],
    ["not moving forward", {}, { previousS: 100 }],
  ])("is not heading for a landmark while %s", (_, scene, option) => {
    setup({ map: {} }).map(1000, mapScene(scene), options(option));
    expect(vi.mocked(drawMinimap).mock.calls[0][4]).toBe(false);
  });
});

describe("grip readout", () => {
  it("shows the surface and refreshes only once more than 120 ms have passed", () => {
    const el = gripReadout();
    const hud = setup({ grip: el });
    hud.grip(1000, gripSample());
    expect(el.children[0].textContent).toBe("Tarmac grip ×1.00");
    const grass = gripSample({ surface: { name: "Grass", factor: 0.456 } });
    hud.grip(1120, grass);
    expect(el.children[0].textContent).toBe("Tarmac grip ×1.00");
    hud.grip(1121, grass);
    expect(el.children[0].textContent).toBe("Grass grip ×0.46");
  });

  it("does not work out the sample until the readout is due", () => {
    const hud = setup({ grip: gripReadout() });
    const surface = vi.fn(() => ({ name: "Tarmac", factor: 1 }));
    const sample: GripSample = { ...gripSample(), get surface() { return surface(); } };
    surface.mockClear();
    hud.grip(1000, sample);
    hud.grip(1060, sample);
    expect(surface).toHaveBeenCalledTimes(1);
  });

  it("writes nothing when nothing has changed", () => {
    const hud = setup({ grip: gripReadout() });
    const busy = gripSample({ locked: true, abs: true, wheelspin: 0.1, stability: true });
    hud.grip(1000, busy);
    expect(writes).toBeGreaterThan(0);
    writes = 0;
    hud.grip(2000, busy);
    expect(writes).toBe(0);
  });

  it.each([
    ["Wheels locked", { locked: true, wheelspin: 1, slide: 1 }],
    ["Wheelspin", { wheelspin: 0.21, slide: 1 }],
    ["Sliding", { wheelspin: 0.2, slide: 0.36 }],
    ["", { wheelspin: 0.2, slide: 0.35 }],
  ])("warns %j", (text, over) => {
    const el = gripReadout();
    setup({ grip: el }).grip(1000, gripSample(over));
    expect(el.dataset.warn).toBe(text);
    expect(el.children[1].textContent).toBe(text);
  });

  it.each([
    ["ABS", { abs: true }, [true, false, false]],
    ["TC", { wheelspin: 0.05 }, [false, true, false]],
    ["ESC", { stability: true }, [false, false, true]],
    ["no light at the wheelspin threshold", { wheelspin: 0.04 }, [false, false, false]],
    ["no light with traction control off", { wheelspin: 1, tc: false }, [false, false, false]],
  ])("lights %s and puts it out again", (_, over, expected) => {
    const el = gripReadout();
    const hud = setup({ grip: el });
    const lit = () => el.children[2].children.map((light) => light.lit.has("lit"));
    hud.grip(1000, gripSample(over));
    expect(lit()).toEqual(expected);
    hud.grip(2000, gripSample());
    expect(lit()).toEqual([false, false, false]);
  });

  it("keeps the traction light steady while quick stabs of throttle spin the wheels", () => {
    const el = gripReadout();
    const hud = setup({ grip: el });
    const tc = el.children[2].children[1];
    let changes = 0;
    let was = false;
    for (let now = 1000; now < 21_000; now += GRIP_MS + 1) {
      hud.grip(now, gripSample({ wheelspin: Math.floor(now / 330) % 2 ? 0.12 : 0 }));
      const is = tc.lit.has("lit");
      if (is !== was) changes++;
      was = is;
    }
    expect(was).toBe(true);
    expect(changes).toBe(1);
    hud.grip(21_000 + LAMP_HOLD_MS, gripSample());
    expect(tc.lit.has("lit")).toBe(false);
  });

  it("puts the traction light out at once when traction control is switched off", () => {
    const el = gripReadout();
    const hud = setup({ grip: el });
    hud.grip(1000, gripSample({ wheelspin: 0.12 }));
    hud.grip(1000 + GRIP_MS + 1, gripSample({ wheelspin: 0.12, tc: false }));
    expect(el.children[2].children[1].lit.has("lit")).toBe(false);
  });
});

describe("cluster", () => {
  it("stays bright for the hold after the last input, then may dim", () => {
    const hud = setup({});
    expect(hud.cluster(1000, clusterSample(), false)).toBe(false);
    expect(hud.cluster(1000, clusterSample({ throttle: 1 }), false)).toBe(true);
    expect(hud.cluster(1000 + CLUSTER_HOLD_MS - 1, clusterSample(), false)).toBe(true);
    expect(hud.cluster(1000 + CLUSTER_HOLD_MS, clusterSample(), false)).toBe(false);
  });

  it("is brought up by a forced event", () => {
    const hud = setup({});
    expect(hud.cluster(1000, clusterSample(), true)).toBe(true);
    expect(hud.cluster(1000 + CLUSTER_WARNING_HOLD_MS, clusterSample(), false)).toBe(false);
  });

  it("lets the hold run out while paused, without extending it", () => {
    const hud = setup({});
    hud.cluster(1000, clusterSample({ throttle: 1 }), false);
    expect(hud.cluster(2000, null, true)).toBe(true);
    expect(hud.cluster(1000 + CLUSTER_HOLD_MS, null, true)).toBe(false);
  });
});

it("starts the map and grip afresh on a new road but keeps the cluster's hold", () => {
  const el = gripReadout();
  const hud = setup({ map: {}, grip: el });
  hud.map(1000, mapScene(), options());
  hud.grip(1000, gripSample());
  hud.cluster(1000, clusterSample({ throttle: 1 }), false);
  hud.restart();
  hud.map(1010, mapScene(), options());
  hud.grip(1010, gripSample({ surface: { name: "Snow", factor: 0.3 } }));
  expect(drawMinimap).toHaveBeenCalledTimes(2);
  expect(el.children[0].textContent).toBe("Snow grip ×0.30");
  expect(hud.cluster(1010, clusterSample(), false)).toBe(true);
});

it("ignores missing elements, and fills them in as soon as they appear", () => {
  const present: { warning?: FakeElement; map?: object; grip?: FakeElement } = {};
  const hud = setup(present);
  const scene = mapScene();
  hud.warning("closed");
  hud.map(1000, scene, options());
  hud.grip(1000, gripSample());
  expect(writes).toBe(0);
  expect(scene.journeyScenery.update).not.toHaveBeenCalled();
  expect(drawMinimap).not.toHaveBeenCalled();
  present.warning = warningBanner();
  present.map = {};
  present.grip = gripReadout();
  hud.warning("closed");
  hud.map(1001, scene, options());
  hud.grip(1001, gripSample());
  expect(present.warning.dataset.kind).toBe("closed");
  expect(drawMinimap).toHaveBeenCalledTimes(1);
  expect(present.grip.dataset.text).toBe("Tarmac grip ×1.00");
});
