import { isValidElement, type ReactElement, type ReactNode } from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { push, trackEvent, stopPreview, hookState } = vi.hoisted(() => ({
  push: vi.fn(),
  trackEvent: vi.fn(),
  stopPreview: vi.fn(),
  hookState: { query: "" },
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: (init: unknown) => [init === "" ? hookState.query : init, () => {}],
    useEffect: () => {},
    useRef: () => ({ current: null }),
    useMemo: (fn: () => unknown) => fn(),
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("../lib/analytics", () => ({ trackEvent }));
vi.mock("../lib/audio/preview", () => ({ playPreview: vi.fn(), stopPreview }));
vi.mock("../lib/garageStore", () => ({
  toggleFavourite: vi.fn(() => false),
  useStoredList: (key: string) => (key === "recent" ? ["m3-gtr"] : []),
}));

import { GarageGrid, searchEnterTarget, surpriseTarget, vehicleHref, type GarageVehicle } from "../components/GarageGrid";

const vehicles: GarageVehicle[] = [
  {
    id: "m3-gtr",
    name: "BMW M3 GTR",
    type: "car",
    description: "Race car",
    character: "Responsive engine and rear-wheel drive.",
    cruise: { drive: "rwd", kg: 1400, abs: true, tc: false, esc: false },
    engineType: "V8",
    category: "Race",
    layout: "V8",
    displacement: "4.0L",
    powerHp: 500,
    redlineRpm: 8000,
    accent: "#fff",
    silhouette: "coupe",
    turbo: false,
    recorded: false,
    card: null,
    base: "/models/cars/bmw-m3-gtr",
    preview: null,
  },
  {
    id: "porsche-911",
    name: "Porsche 911",
    type: "car",
    description: "Sports car",
    character: "Responsive engine and rear-wheel drive.",
    cruise: { drive: "rwd", kg: 1400, abs: true, tc: false, esc: false },
    engineType: "Flat-6",
    category: "Sports",
    layout: "Flat-6",
    displacement: "3.0L",
    powerHp: 450,
    redlineRpm: 7500,
    accent: "#f00",
    silhouette: "coupe",
    turbo: true,
    recorded: false,
    card: null,
    base: "/models/cars/porsche-911",
    preview: null,
  },
];

type Props = Record<string, unknown> & { children?: ReactNode };

function findAll(node: ReactNode, pred: (el: ReactElement<Props>) => boolean, out: ReactElement<Props>[] = []) {
  if (Array.isArray(node)) node.forEach((n) => findAll(n, pred, out));
  else if (isValidElement<Props>(node)) {
    if (pred(node)) out.push(node);
    findAll(node.props.children, pred, out);
  }
  return out;
}

function tree(base?: string, query = "") {
  hookState.query = query;
  return GarageGrid({ vehicles, ...(base ? { base } : {}) }) as ReactElement<Props>;
}

function pressEnter(root: ReactElement<Props>) {
  const [input] = findAll(root, (el) => el.props["aria-label"] === "Search vehicles");
  (input.props.onKeyDown as (e: unknown) => void)({ key: "Enter", currentTarget: { blur() {} } });
}

function surprise(root: ReactElement<Props>) {
  const [button] = findAll(root, (el) => typeof el.props["aria-label"] === "string" && (el.props["aria-label"] as string).startsWith("Surprise me"));
  (button.props.onClick as () => void)();
}

function render(base?: string) {
  hookState.query = "";
  return renderToStaticMarkup(createElement(GarageGrid, { vehicles, ...(base ? { base } : {}) }));
}

const BASES = [
  ["default", undefined, "/drive"],
  ["drive", "/drive", "/drive"],
  ["cruise", "/cruise", "/cruise"],
] as const;

beforeEach(() => {
  push.mockClear();
  trackEvent.mockClear();
  stopPreview.mockClear();
  vi.restoreAllMocks();
});

describe("garage navigation", () => {
  it("builds vehicle hrefs for both bases", () => {
    expect(vehicleHref("/drive", "m3-gtr")).toBe("/drive/m3-gtr");
    expect(vehicleHref("/cruise", "m3-gtr")).toBe("/cruise/m3-gtr");
  });

  it("search Enter target helper picks the first result and is null when empty", () => {
    expect(searchEnterTarget(vehicles)?.id).toBe("m3-gtr");
    expect(searchEnterTarget([])).toBeNull();
  });

  it("surprise target helper prefers shown results and falls back to all", () => {
    expect(surpriseTarget([vehicles[1]], vehicles)?.id).toBe("porsche-911");
    expect(vehicles).toContain(surpriseTarget([], vehicles));
    expect(surpriseTarget([], [])).toBeNull();
  });

  for (const [label, base, prefix] of BASES) {
    describe(`${label} base`, () => {
      it("card links stay in the base", () => {
        const html = render(base);
        expect(html).toContain(`href="${prefix}/m3-gtr"`);
        expect(html).toContain(`href="${prefix}/porsche-911"`);
        const other = prefix === "/drive" ? "/cruise" : "/drive";
        expect(html).not.toContain(`href="${other}/`);
      });

      it("recent pill links stay in the base and clean up the preview", () => {
        const pills = findAll(tree(base), (el) => el.props.className === "recent-pill");
        expect(pills).toHaveLength(1);
        expect(pills[0].props.href).toBe(`${prefix}/m3-gtr`);
        (pills[0].props.onClick as () => void)();
        expect(stopPreview).toHaveBeenCalledTimes(1);
        expect(trackEvent).toHaveBeenCalledWith("vehicle_picked", { vehicle: "m3-gtr", via: "recent" });
      });

      it("search Enter pushes the first match inside the base", () => {
        pressEnter(tree(base, "porsche"));
        expect(push).toHaveBeenCalledTimes(1);
        expect(push).toHaveBeenCalledWith(`${prefix}/porsche-911`);
        expect(stopPreview).toHaveBeenCalledTimes(1);
        expect(trackEvent).toHaveBeenCalledWith("vehicle_picked", { vehicle: "porsche-911", via: "search" });
      });

      it("search Enter with no results does not navigate or track", () => {
        pressEnter(tree(base, "zzzz-no-match"));
        expect(push).not.toHaveBeenCalled();
        expect(trackEvent).not.toHaveBeenCalled();
      });

      it("Surprise me draws from the filtered pool inside the base", () => {
        surprise(tree(base, "porsche"));
        expect(push).toHaveBeenCalledTimes(1);
        expect(push).toHaveBeenCalledWith(`${prefix}/porsche-911`);
        expect(stopPreview).toHaveBeenCalledTimes(1);
        expect(trackEvent).toHaveBeenCalledWith("vehicle_picked", { vehicle: "porsche-911", via: "random" });
      });

      it("Surprise me falls back to all vehicles when nothing matches", () => {
        vi.spyOn(Math, "random").mockReturnValue(0);
        surprise(tree(base, "zzzz-no-match"));
        expect(push).toHaveBeenCalledWith(`${prefix}/m3-gtr`);
      });
    });
  }
});
