import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** How React behaves here: as on the server, as in a browser, or with state a test can step by hand. */
const react = vi.hoisted(() => ({
  mode: "browser" as "server" | "browser" | "stepped",
  states: [] as unknown[],
  index: 0,
  subscribe: null as ((changed: () => void) => () => void) | null,
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const stepped = () => react.mode === "stepped";
  return {
    ...actual,
    useState: (initial: unknown) => {
      if (!stepped()) return actual.useState(initial);
      const at = react.index++;
      if (!(at in react.states)) react.states[at] = typeof initial === "function" ? initial() : initial;
      return [react.states[at], (value: unknown) => {
        react.states[at] = typeof value === "function" ? value(react.states[at]) : value;
      }];
    },
    useRef: (current: unknown) => (stepped() ? { current } : actual.useRef(current)),
    useMemo: (make: () => unknown, deps: unknown[]) => (stepped() ? make() : actual.useMemo(make, deps)),
    useEffect: (effect: () => void, deps?: unknown[]) => (stepped() ? undefined : actual.useEffect(effect, deps)),
    useLayoutEffect: (effect: () => void, deps?: unknown[]) => (stepped() ? undefined : actual.useLayoutEffect(effect, deps)),
    useSyncExternalStore: (subscribe: (changed: () => void) => () => void, now: () => unknown, server: () => unknown) => {
      if (react.mode === "server") return actual.useSyncExternalStore(subscribe, now, server);
      react.subscribe = subscribe;
      return now();
    },
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => undefined }) }));

type Props = Record<string, unknown> & { children?: ReactNode };
type Store = typeof import("../lib/save/store");
type Reason = "full" | "blocked" | "newer";

const FULL = "Storage is full. New progress may not be kept.";
const BLOCKED = "This browser is blocking storage. Progress will not be kept.";
const NEWER = "This progress was saved by a newer version. Reload the page to continue.";

let store: Store;
let SaveNotice: typeof import("../components/SaveNotice").SaveNotice;

const slot = { name: "notice-test", version: 1, parse: (data: unknown) => data as number, fallback: () => 0 };

function save(outcome: "ok" | Reason) {
  const newer = JSON.stringify({ v: 2, data: 1 });
  return store.writeSlot(slot, 1, {
    getItem: () => (outcome === "newer" ? newer : null),
    setItem: () => {
      if (outcome === "full") throw Object.assign(new Error("full"), { name: "QuotaExceededError" });
      if (outcome === "blocked") throw new Error("blocked");
    },
    removeItem: () => undefined,
  });
}

function findAll(node: ReactNode, wanted: (el: ReactElement<Props>) => boolean, found: ReactElement<Props>[] = []) {
  if (Array.isArray(node)) node.forEach((child) => findAll(child, wanted, found));
  else if (isValidElement<Props>(node)) {
    if (wanted(node)) found.push(node);
    findAll(node.props.children, wanted, found);
  }
  return found;
}

const notice = () => renderToStaticMarkup(createElement(SaveNotice));
const statuses = (html: string) => [...html.matchAll(/<p role="status"[^>]*>([^<]*)<\/p>/g)].map((m) => m[1]);
const count = (html: string, text: string) => html.split(text).length - 1;

function dismiss(props: Parameters<typeof SaveNotice>[0] = {}) {
  const [button] = findAll(SaveNotice(props), (el) => el.type === "button");
  (button.props.onClick as () => void)();
}

beforeEach(async () => {
  // a fresh visit: nothing dismissed and nothing failed
  vi.resetModules();
  react.mode = "browser";
  react.states = [];
  react.index = 0;
  store = await import("../lib/save/store");
  ({ SaveNotice } = await import("../components/SaveNotice"));
}, 60_000);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("save notice", () => {
  it.each([["full", FULL], ["blocked", BLOCKED], ["newer", NEWER]] as const)("says why nothing is kept when storage is %s", (reason, text) => {
    expect(save(reason)).toEqual({ ok: false, reason });
    expect(statuses(notice())).toEqual([text]);
    expect(notice()).toMatch(/<button type="button"[^>]*>Dismiss<\/button>/);
  });

  it("shows nothing while saving works", () => {
    expect(notice()).toBe("");
    save("ok");
    expect(notice()).toBe("");
  });

  it("goes away after a later good save", () => {
    save("full");
    expect(notice()).not.toBe("");
    save("ok");
    expect(notice()).toBe("");
  });

  it("is empty in server markup, whatever has failed", () => {
    save("blocked");
    react.mode = "server";
    expect(notice()).toBe("");
  });

  it("stays away once dismissed, even when the same thing fails again after a good save", () => {
    save("full");
    dismiss();
    expect(notice()).toBe("");
    save("full");
    expect(notice()).toBe("");
    save("ok");
    save("full");
    expect(notice()).toBe("");
  });

  it("comes back when the reason changes, and again when it changes back", () => {
    save("full");
    dismiss();
    save("blocked");
    expect(statuses(notice())).toEqual([BLOCKED]);
    save("full");
    expect(statuses(notice())).toEqual([FULL]);
  });

  it("redraws on a failure, a dismissal and a good save, and not after it is gone", () => {
    notice();
    const changed = vi.fn();
    const stop = react.subscribe!(changed);
    save("full");
    expect(changed).toHaveBeenCalledTimes(1);
    dismiss();
    expect(changed).toHaveBeenCalledTimes(2);
    save("ok");
    expect(changed).toHaveBeenCalledTimes(3);
    stop();
    save("blocked");
    dismiss();
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it("tells its screen when it is dismissed, so the focus has somewhere to go", () => {
    save("full");
    const onDismiss = vi.fn();
    dismiss({ onDismiss });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});

describe("in the garage", () => {
  const vehicle = {
    id: "alpha", name: "Alpha", type: "car" as const, description: "A car", character: "Quick.",
    cruise: { drive: "rwd" as const, kg: 1200, abs: true, tc: false, esc: false },
    engineType: "V8", category: "Road", layout: "V8", displacement: "4.0L", powerHp: 400, redlineRpm: 7000,
    accent: "#fff", silhouette: "coupe" as const, turbo: false, recorded: false, card: null, base: "/a", preview: null,
  };

  it.each(["/drive", "/cruise"])("shows one notice above the list at %s, and changes nothing else", async (base) => {
    const { GarageGrid } = await import("../components/GarageGrid");
    const garage = () => renderToStaticMarkup(createElement(GarageGrid, { vehicles: [vehicle], base }));
    const usual = garage();
    expect(usual).not.toContain("Dismiss");
    save("full");
    const failing = garage();
    expect(count(failing, FULL)).toBe(1);
    expect(failing.indexOf(FULL)).toBeLessThan(failing.indexOf('aria-label="Vehicles"'));
    expect(failing.replace(notice(), "")).toBe(usual);
    save("ok");
    expect(garage()).toBe(usual);
  }, 60_000);
});

describe("in Cruise", () => {
  async function cruise() {
    vi.stubGlobal("location", { search: "" });
    const { default: CruiseView } = await import("../components/cruise/CruiseView");
    const { SettingsPanel } = await import("../components/cruise/SettingsPanel");
    const { vehicles } = await import("../lib/vehicles");
    const car = vehicles[0];
    const props = { vehicle: car, prev: car, next: car, maxKmh: 300, garage: [] };
    const { useCruiseLoading } = await import("../components/LoadingStage");
    const Screen = () => CruiseView({ ...props, loadControls: useCruiseLoading().controls });
    const screen = () => {
      react.mode = "stepped";
      react.index = 0;
      const tree = Screen();
      react.mode = "browser";
      return tree;
    };
    return {
      road: () => renderToStaticMarkup(createElement(Screen)),
      menus: () => findAll(screen(), (el) => el.type === SettingsPanel),
      loose: () => findAll(screen(), (el) => el.type === SaveNotice),
      pressMenu: () => {
        const [button] = findAll(screen(), (el) => el.props["aria-label"] === "Menu");
        (button.props.onClick as () => void)();
      },
    };
  }

  it("stays hidden while driving", async () => {
    const view = await cruise();
    save("blocked");
    const html = view.road();
    expect(html).toContain("cruise-canvas");
    expect(html).not.toContain(BLOCKED);
    expect(view.menus()).toHaveLength(0);
    expect(view.loose()).toHaveLength(0);
  }, 60_000);

  it("shows one notice in the pause menu, none once driving again, and leaves a working menu as it was", async () => {
    const view = await cruise();
    view.pressMenu();
    const [menu] = view.menus();
    const usual = renderToStaticMarkup(menu);
    expect(usual).toContain("CRUISE / PAUSED");
    expect(usual).toBe(renderToStaticMarkup(createElement(menu.type, { ...menu.props, driveSummary: undefined })));
    save("blocked");
    const failing = renderToStaticMarkup(view.menus()[0]);
    expect(statuses(failing)).toEqual([BLOCKED]);
    expect(failing.replace(notice(), "")).toBe(usual);
    expect(view.loose()).toHaveLength(0);
    view.pressMenu();
    expect(view.menus()).toHaveLength(0);
    expect(view.loose()).toHaveLength(0);
  }, 60_000);
});
