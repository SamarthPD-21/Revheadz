import { Fragment, createElement, isValidElement, type DependencyList, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface HarnessSlot {
  value?: unknown;
  deps?: readonly unknown[];
  subscribed?: boolean;
  unsubscribe?: () => void;
}

interface HarnessInstance {
  slots: HarnessSlot[];
  index: number;
}

const harness = vi.hoisted(() => {
  const instances = new Map<string, HarnessInstance>();
  const state = {
    active: false,
    current: null as HarnessInstance | null,
    rerender: null as (() => void) | null,
    instances,
    reset() {
      for (const instance of instances.values()) {
        for (const slot of instance.slots) slot.unsubscribe?.();
      }
      instances.clear();
      state.current = null;
      state.active = false;
      state.rerender = null;
    },
    component<T>(path: string, fn: () => T): T {
      const instance = instances.get(path) ?? { slots: [], index: 0 };
      instance.index = 0;
      instances.set(path, instance);
      const previous = state.current;
      state.current = instance;
      try {
        return fn();
      } finally {
        state.current = previous;
      }
    },
    schedule() {
      state.rerender?.();
    },
  };
  return state;
});

const nav = vi.hoisted(() => ({ push: vi.fn() }));
const analytics = vi.hoisted(() => ({ trackEvent: vi.fn() }));
const previewApi = vi.hoisted(() => ({
  playPreview: vi.fn(),
  stopPreview: vi.fn(),
  onState: null as ((state: { status: string; at?: number }) => void) | null,
}));
const store = vi.hoisted(() => ({
  favourites: [] as string[],
  toggleFavourite: vi.fn(() => true),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const slotAt = (index: number): HarnessSlot => {
    const instance = harness.current!;
    return (instance.slots[index] ??= {});
  };
  return {
    ...actual,
    useState<T>(init: T | (() => T)) {
      if (!harness.active || !harness.current) return actual.useState(init);
      const instance = harness.current;
      const slot = slotAt(instance.index++);
      if (!("value" in slot)) slot.value = typeof init === "function" ? (init as () => T)() : init;
      const set = (next: T | ((previous: T) => T)) => {
        const value = typeof next === "function" ? (next as (previous: T) => T)(slot.value as T) : next;
        if (Object.is(value, slot.value)) return;
        slot.value = value;
        harness.schedule();
      };
      return [slot.value as T, set] as [T, typeof set];
    },
    useRef<T>(init: T) {
      if (!harness.active || !harness.current) return actual.useRef(init);
      const instance = harness.current;
      const slot = slotAt(instance.index++);
      if (!("value" in slot)) slot.value = { current: init };
      return slot.value as { current: T };
    },
    useMemo<T>(fn: () => T, deps?: readonly unknown[]) {
      if (!harness.active || !harness.current) return actual.useMemo(fn, deps as DependencyList);
      const instance = harness.current;
      const slot = slotAt(instance.index++);
      const depsChanged =
        !("value" in slot) ||
        !deps ||
        !slot.deps ||
        deps.length !== slot.deps.length ||
        deps.some((dep, i) => !Object.is(dep, slot.deps![i]));
      if (depsChanged) {
        slot.value = fn();
        slot.deps = deps;
      }
      return slot.value as T;
    },
    useEffect(effect: () => void | (() => void), deps?: readonly unknown[]) {
      if (!harness.active) return actual.useEffect(effect, deps as DependencyList);
    },
    useSyncExternalStore<T>(
      subscribe: (onStoreChange: () => void) => () => void,
      getSnapshot: () => T,
      getServerSnapshot?: () => T,
    ) {
      if (!harness.active || !harness.current) return actual.useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
      const instance = harness.current;
      const slot = slotAt(instance.index++);
      if (!slot.subscribed) {
        slot.subscribed = true;
        slot.unsubscribe = subscribe(() => harness.schedule());
      }
      return getSnapshot();
    },
  };
});

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: nav.push }) }));
vi.mock("next/link", async () => {
  const { createElement: h } = await import("react");
  return {
    default: (props: { href: string | { pathname?: string }; onClick?: () => void; className?: string; children?: ReactNode }) =>
      h("a", { href: typeof props.href === "string" ? props.href : String(props.href), onClick: props.onClick, className: props.className }, props.children),
  };
});
vi.mock("../lib/analytics", () => ({ trackEvent: analytics.trackEvent }));
vi.mock("../lib/audio/preview", () => ({
  playPreview: previewApi.playPreview,
  stopPreview: previewApi.stopPreview,
}));
vi.mock("../lib/garageStore", () => ({
  toggleFavourite: store.toggleFavourite,
  useStoredList: (key: string) => (key === "favourites" ? store.favourites : []),
}));

import {
  DEFAULT_GARAGE_LAYOUT,
  GARAGE_LAYOUT_KEY,
  GarageGrid,
  parseGarageLayout,
  readGarageLayout,
  resetGarageLayoutCache,
  writeGarageLayout,
  type GarageVehicle,
} from "../components/GarageGrid";
import { garageLayoutSlot } from "../lib/save/garage";
import { slotKey } from "../lib/save/store";

const LAYOUT_SAVE_KEY = slotKey(garageLayoutSlot);

const vehicle: GarageVehicle = {
  id: "gt3",
  name: "GT3 RS",
  type: "car",
  description: "Track weapon.",
  character: "Sharp and loud.",
  cruise: { drive: "rwd", kg: 1450, abs: true, tc: true, esc: true },
  engineType: "flat-six",
  category: "Sports",
  layout: "Flat-6",
  displacement: "4.0 L",
  powerHp: 520,
  redlineRpm: 9000,
  accent: "#ff3b30",
  silhouette: "coupe",
  turbo: false,
  recorded: true,
  make: "Porsche",
  year: "2022",
  card: null,
  base: "/sounds/gt3",
  preview: null,
};

const vehicleWithPreview: GarageVehicle = {
  ...vehicle,
  preview: { idle: "/sounds/gt3/idle.ogg", idleRpm: 900, rev: "/sounds/gt3/rev.ogg", revRpm: 8000 },
};

function memoryStorage(data = new Map<string, string>()) {
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

function renderNode(node: ReactNode, path: string): ReactNode {
  if (Array.isArray(node)) return node.map((child, i) => renderNode(child, `${path}/${i}`));
  if (!isValidElement(node)) return node;
  const element = node as ReactElement<Record<string, unknown>>;
  if (element.type === Fragment) return renderNode(element.props.children as ReactNode, path);
  if (typeof element.type === "function") {
    const name = (element.type as { name?: string }).name || "component";
    const key = element.key != null ? `#${String(element.key)}` : "";
    const childPath = `${path}/${name}${key}`;
    const type = element.type as (props: Record<string, unknown>) => ReactNode;
    const output = harness.component(childPath, () => type(element.props));
    return renderNode(output, childPath);
  }
  if (typeof element.type === "string") {
    const key = element.key != null ? `#${String(element.key)}` : "";
    const children = element.props.children === undefined ? undefined : renderNode(element.props.children as ReactNode, `${path}/${element.type}${key}`);
    return { ...element, props: { ...element.props, children } } as ReactElement;
  }
  return element;
}

function mount(vehicles: GarageVehicle[]) {
  let tree: ReactNode = null;
  const rerender = () => {
    harness.active = true;
    tree = renderNode(createElement(GarageGrid, { vehicles }), "root");
  };
  harness.reset();
  harness.rerender = rerender;
  rerender();
  return {
    get tree() {
      return tree;
    },
    unmount() {
      harness.reset();
    },
  };
}

function walk(node: ReactNode, visit: (element: ReactElement<Record<string, unknown>>) => void): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit);
    return;
  }
  if (!isValidElement(node)) return;
  const element = node as ReactElement<Record<string, unknown>>;
  visit(element);
  if (typeof element.type === "string" || element.type === Fragment) {
    walk(element.props.children as ReactNode, visit);
  }
}

function buttons(tree: ReactNode): ReactElement<Record<string, unknown>>[] {
  const found: ReactElement<Record<string, unknown>>[] = [];
  walk(tree, (element) => {
    if (element.type === "button") found.push(element);
  });
  return found;
}

function findButton(tree: ReactNode, labelOrText: string): ReactElement<Record<string, unknown>> {
  const matches = buttons(tree).filter(
    (button) => button.props["aria-label"] === labelOrText || button.props.children === labelOrText,
  );
  if (matches.length !== 1) throw new Error(`expected one button for "${labelOrText}", found ${matches.length}`);
  return matches[0];
}

function findOne(tree: ReactNode, predicate: (element: ReactElement<Record<string, unknown>>) => boolean): ReactElement<Record<string, unknown>> {
  const matches: ReactElement<Record<string, unknown>>[] = [];
  walk(tree, (element) => {
    if (predicate(element)) matches.push(element);
  });
  if (matches.length !== 1) throw new Error(`expected one matching element, found ${matches.length}`);
  return matches[0];
}

function click(element: ReactElement<Record<string, unknown>>): void {
  const handler = element.props.onClick as (() => void) | undefined;
  if (!handler) throw new Error("element has no click handler");
  handler();
}

describe("garage layout preference", () => {
  it("parses known values and falls back to the default", () => {
    expect(parseGarageLayout("compact")).toBe("compact");
    expect(parseGarageLayout("detailed")).toBe("detailed");
    expect(parseGarageLayout('"detailed"')).toBe("detailed");
    for (const bad of [null, undefined, "", "grid", "{", "42", '"nope"']) {
      expect(parseGarageLayout(bad)).toBe(DEFAULT_GARAGE_LAYOUT);
    }
  });

  it("reads and writes through storage", () => {
    const storage = memoryStorage();
    expect(readGarageLayout(storage)).toBe(DEFAULT_GARAGE_LAYOUT);
    expect(writeGarageLayout("detailed", storage)).toBe(true);
    expect(storage.data.get(LAYOUT_SAVE_KEY)).toBe('{"v":1,"data":"detailed"}');
    expect(storage.data.has(GARAGE_LAYOUT_KEY)).toBe(false);
    expect(readGarageLayout(storage)).toBe("detailed");
    expect(writeGarageLayout("compact", storage)).toBe(true);
    expect(storage.data.get(LAYOUT_SAVE_KEY)).toBe('{"v":1,"data":"compact"}');
    expect(readGarageLayout(storage)).toBe("compact");
  });

  it.each([
    ["compact", "compact"],
    ["detailed", "detailed"],
    ['"compact"', "compact"],
    ['"detailed"', "detailed"],
  ] as const)("loads layout from the old key text %s and leaves it as it was", (old, expected) => {
    const storage = memoryStorage(new Map([[GARAGE_LAYOUT_KEY, old]]));
    expect(readGarageLayout(storage)).toBe(expected);
    expect(writeGarageLayout(expected === "compact" ? "detailed" : "compact", storage)).toBe(true);
    expect(storage.data.get(GARAGE_LAYOUT_KEY)).toBe(old);
    expect(readGarageLayout(storage)).toBe(expected === "compact" ? "detailed" : "compact");
  });

  it("survives storage failures", () => {
    const broken = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
    };
    expect(readGarageLayout(broken)).toBe(DEFAULT_GARAGE_LAYOUT);
    expect(writeGarageLayout("detailed", broken)).toBe(false);
    expect(readGarageLayout(null)).toBe(DEFAULT_GARAGE_LAYOUT);
    expect(writeGarageLayout("compact", null)).toBe(false);
  });
});

describe("garage layout markup", () => {
  const html = renderToStaticMarkup(createElement(GarageGrid, { vehicles: [vehicleWithPreview] }));

  it("renders the default layout on the server so hydration matches", () => {
    expect(html).toContain(`data-layout="${DEFAULT_GARAGE_LAYOUT}"`);
  });

  it("offers an accessible layout selector", () => {
    expect(html).toContain('role="group" aria-label="Garage layout"');
    expect(html).toMatch(/<button[^>]*aria-pressed="true"[^>]*>Compact<\/button>/);
    expect(html).toMatch(/<button[^>]*aria-pressed="false"[^>]*>Detailed<\/button>/);
  });

  it("keeps the compact card controls labelled and the specs present", () => {
    expect(html).toContain('aria-label="Add GT3 RS to favourites"');
    expect(html).toContain('aria-label="Hear GT3 RS rev"');
    expect(html).toContain('aria-label="Details for GT3 RS"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain("520 hp");
    expect(html).toContain("Sharp and loud.");
    expect(html).toContain("4.0 L");
  });
});

describe("garage layout interaction", () => {
  beforeEach(() => {
    vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn() });
    vi.stubGlobal("localStorage", memoryStorage());
    resetGarageLayoutCache();
    nav.push.mockClear();
    analytics.trackEvent.mockClear();
    previewApi.playPreview.mockReset();
    previewApi.stopPreview.mockReset();
    previewApi.onState = null;
    store.toggleFavourite.mockClear();
    store.favourites = [];
  });

  afterEach(() => {
    harness.reset();
    vi.unstubAllGlobals();
    resetGarageLayoutCache();
  });

  it("switches to Detailed, updates pressed state and persists across reload", () => {
    const first = mount([vehicleWithPreview]);
    expect(findOne(first.tree, (el) => el.props["data-layout"] !== undefined).props["data-layout"]).toBe("compact");

    click(findButton(first.tree, "Detailed"));
    expect(findOne(first.tree, (el) => el.props["data-layout"] !== undefined).props["data-layout"]).toBe("detailed");
    expect(findButton(first.tree, "Detailed").props["aria-pressed"]).toBe(true);
    expect(findButton(first.tree, "Compact").props["aria-pressed"]).toBe(false);
    expect((localStorage as unknown as { getItem: (k: string) => string | null }).getItem(LAYOUT_SAVE_KEY)).toBe('{"v":1,"data":"detailed"}');
    expect((localStorage as unknown as { getItem: (k: string) => string | null }).getItem(GARAGE_LAYOUT_KEY)).toBeNull();
    expect(nav.push).not.toHaveBeenCalled();

    first.unmount();
    resetGarageLayoutCache();
    const reloaded = mount([vehicleWithPreview]);
    expect(findOne(reloaded.tree, (el) => el.props["data-layout"] !== undefined).props["data-layout"]).toBe("detailed");
    expect(findButton(reloaded.tree, "Detailed").props["aria-pressed"]).toBe(true);

    click(findButton(reloaded.tree, "Compact"));
    expect(findOne(reloaded.tree, (el) => el.props["data-layout"] !== undefined).props["data-layout"]).toBe("compact");
    expect(findButton(reloaded.tree, "Compact").props["aria-pressed"]).toBe(true);
    expect((localStorage as unknown as { getItem: (k: string) => string | null }).getItem(LAYOUT_SAVE_KEY)).toBe('{"v":1,"data":"compact"}');
    reloaded.unmount();
  });

  it("applies a layout change saved in another tab", () => {
    const storage = memoryStorage();
    const listeners: Array<(event: StorageEvent) => void> = [];
    vi.stubGlobal("window", {
      addEventListener: (type: string, listener: (event: StorageEvent) => void) => {
        if (type === "storage") listeners.push(listener);
      },
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal("localStorage", storage);
    resetGarageLayoutCache();
    const view = mount([vehicleWithPreview]);
    expect(findOne(view.tree, (el) => el.props["data-layout"] !== undefined).props["data-layout"]).toBe("compact");

    storage.data.set(LAYOUT_SAVE_KEY, '{"v":1,"data":"detailed"}');
    for (const listener of listeners) listener({ key: LAYOUT_SAVE_KEY } as StorageEvent);

    expect(findOne(view.tree, (el) => el.props["data-layout"] !== undefined).props["data-layout"]).toBe("detailed");
    expect(findButton(view.tree, "Detailed").props["aria-pressed"]).toBe(true);
    view.unmount();
  });

  it("keeps the chosen layout in memory when storage rejects writes", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("quota");
      },
    });
    const view = mount([vehicleWithPreview]);
    click(findButton(view.tree, "Detailed"));
    expect(findOne(view.tree, (el) => el.props["data-layout"] !== undefined).props["data-layout"]).toBe("detailed");
    expect(findButton(view.tree, "Detailed").props["aria-pressed"]).toBe(true);
    view.unmount();

    resetGarageLayoutCache();
    const reloaded = mount([vehicleWithPreview]);
    expect(findOne(reloaded.tree, (el) => el.props["data-layout"] !== undefined).props["data-layout"]).toBe("compact");
    reloaded.unmount();
  });

  it("runs favourite, preview and disclosure actions without navigating", () => {
    previewApi.playPreview.mockImplementation(
      (_owner: object, _id: string, _base: string, _sounds: unknown, onState: (state: { status: string; at?: number }) => void) => {
        previewApi.onState = onState;
        onState({ status: "loading" });
        return true;
      },
    );
    const view = mount([vehicleWithPreview]);

    click(findButton(view.tree, "Add GT3 RS to favourites"));
    expect(store.toggleFavourite).toHaveBeenCalledWith("gt3");
    expect(nav.push).not.toHaveBeenCalled();

    const previewButton = findButton(view.tree, "Hear GT3 RS rev");
    expect(previewButton.props["aria-pressed"]).toBe(false);
    click(previewButton);
    expect(previewApi.playPreview).toHaveBeenCalledTimes(1);
    expect(previewApi.playPreview.mock.calls[0][1]).toBe("gt3");
    expect(previewApi.playPreview.mock.calls[0][2]).toBe("/sounds/gt3");
    expect(previewApi.playPreview.mock.calls[0][3]).toEqual(vehicleWithPreview.preview);
    expect(nav.push).not.toHaveBeenCalled();

    const loading = findButton(view.tree, "Cancel loading GT3 RS preview");
    expect(loading.props["aria-pressed"]).toBe(true);
    previewApi.onState?.({ status: "playing", at: 0 });
    const playing = findButton(view.tree, "Stop GT3 RS preview");
    expect(playing.props["aria-pressed"]).toBe(true);
    expect(findOne(view.tree, (el) => el.type === "article").props["data-playing"]).toBe("1");
    expect(nav.push).not.toHaveBeenCalled();

    const details = findButton(view.tree, "Details for GT3 RS");
    const panelId = details.props["aria-controls"] as string;
    expect(details.props["aria-expanded"]).toBe(false);
    click(details);
    expect(findButton(view.tree, "Details for GT3 RS").props["aria-expanded"]).toBe(true);
    const panel = findOne(view.tree, (el) => el.props.id === panelId);
    expect(panel.props.hidden).toBe(false);
    expect(panel.props.children).toBeTruthy();
    expect(nav.push).not.toHaveBeenCalled();

    const vehicleLink = findOne(view.tree, (el) => el.type === "a" && el.props.className === "card-link inline-flex items-center gap-1.5 outline-none");
    expect(vehicleLink.props.href).toBe("/drive/gt3");
    expect(nav.push).not.toHaveBeenCalled();
    view.unmount();
  });

  it("exposes accessible controls in Detailed as well as Compact", () => {
    const view = mount([vehicleWithPreview]);
    click(findButton(view.tree, "Detailed"));
    const labels = buttons(view.tree).map((button) =>
      typeof button.props["aria-label"] === "string" ? button.props["aria-label"] : button.props.children,
    );
    expect(labels).toContain("Compact");
    expect(labels).toContain("Detailed");
    expect(labels).toContain("Add GT3 RS to favourites");
    expect(labels).toContain("Hear GT3 RS rev");
    expect(labels).toContain("Details for GT3 RS");
    const group = findOne(view.tree, (el) => el.props.role === "group" && el.props["aria-label"] === "Garage layout");
    expect(group.type).toBe("div");
    view.unmount();
  });

  it("keeps preview, favourite and disclosure actions working in Detailed layout", () => {
    previewApi.playPreview.mockImplementation(
      (_owner: object, _id: string, _base: string, _sounds: unknown, onState: (state: { status: string; at?: number }) => void) => {
        previewApi.onState = onState;
        onState({ status: "loading" });
        return true;
      },
    );
    const view = mount([vehicleWithPreview]);
    click(findButton(view.tree, "Detailed"));
    expect(findOne(view.tree, (el) => el.props["data-layout"] !== undefined).props["data-layout"]).toBe("detailed");

    click(findButton(view.tree, "Add GT3 RS to favourites"));
    expect(store.toggleFavourite).toHaveBeenCalledWith("gt3");

    click(findButton(view.tree, "Hear GT3 RS rev"));
    expect(previewApi.playPreview).toHaveBeenCalledTimes(1);
    expect(findButton(view.tree, "Cancel loading GT3 RS preview").props["aria-pressed"]).toBe(true);

    const details = findButton(view.tree, "Details for GT3 RS");
    click(details);
    expect(findButton(view.tree, "Details for GT3 RS").props["aria-expanded"]).toBe(true);
    expect(nav.push).not.toHaveBeenCalled();
    view.unmount();
  });
});
