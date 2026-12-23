import { createElement } from "react";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: vi.fn(actual.useState),
    useRef: vi.fn(actual.useRef),
    useEffect: vi.fn(actual.useEffect),
  };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("../lib/analytics", () => ({ trackEvent: vi.fn() }));
vi.mock("../lib/audio/preview", () => ({ playPreview: vi.fn(), stopPreview: vi.fn() }));
vi.mock("../lib/garageStore", () => ({
  toggleFavourite: vi.fn(() => false),
  useStoredList: () => [],
}));

import { CarArt, VehicleArtImage, artLoadState, decodeArtImage, type ArtLoad } from "../components/CarArt";
import { GarageGrid, type GarageVehicle } from "../components/GarageGrid";
import versions from "../lib/assets/versions.json";
import { getVehicle } from "../lib/vehicles";

function make(id: string, over: Partial<GarageVehicle> = {}): GarageVehicle {
  return {
    id,
    name: id,
    type: "car",
    description: "",
    character: "Responsive engine and rear-wheel drive.",
    cruise: { drive: "rwd", kg: 1400, abs: true, tc: false, esc: false },
    engineType: "V8",
    category: "Sports",
    layout: "V8",
    displacement: "4.0L",
    powerHp: 300,
    redlineRpm: 7000,
    accent: "#fff",
    silhouette: "coupe",
    turbo: false,
    recorded: false,
    card: `/vehicles/${id}/card.webp`,
    base: `/models/${id}`,
    preview: null,
    ...over,
  };
}

describe("garage artwork", () => {
  it("renders the silhouette immediately and keeps the image hidden in initial markup", () => {
    const v = getVehicle("supra_mk4")!;
    const html = renderToStaticMarkup(createElement(CarArt, { v, flip: true, className: "h-20 w-56" }));

    expect(html).toContain("-scale-x-100");
    expect(html).toContain("car-art relative");
    expect(html).toContain(`src="/vehicles/supra_mk4/card.webp?v=${versions.supra_mk4.card}"`);
    expect(html).toContain('data-art-state="loading"');
    expect(html).toContain('class="car-art-fallback"');
    expect(html).not.toContain("art-silhouette-hidden");
  });

  it("keeps a silhouette when the vehicle has no model artwork", () => {
    const v = { ...getVehicle("supra_mk4")!, id: "no-such-model" };
    const html = renderToStaticMarkup(createElement(CarArt, { v, className: "h-20 w-56" }));

    expect(html).toContain("<svg");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("car-art-fallback");
  });

  it("keeps the first three garage images eager and the rest lazy, each over a silhouette", () => {
    const vehicles = [0, 1, 2, 3, 4].map((n) => make(`v${n}`));
    const html = renderToStaticMarkup(createElement(GarageGrid, { vehicles }));
    const images = html.match(/<img[^>]*class="vehicle-render"[^>]*>/g) ?? [];

    expect(images).toHaveLength(5);
    expect(images.filter((tag) => tag.includes('loading="eager"'))).toHaveLength(3);
    expect(images.filter((tag) => tag.includes('loading="lazy"'))).toHaveLength(2);
    expect(images.every((tag) => tag.includes('data-art-state="loading"'))).toBe(true);
    expect(html.match(/vehicle-silhouette vehicle-fallback/g) ?? []).toHaveLength(5);
    expect(html).not.toContain("art-silhouette-hidden");
  });

  it("reports loading for an incomplete image and ready after decode succeeds", async () => {
    let resolveDecode!: () => void;
    const decode = vi.fn(() => new Promise<void>((resolve) => { resolveDecode = resolve; }));
    const img = { complete: false, naturalWidth: 0, decode };

    await expect(decodeArtImage(img)).resolves.toBe("loading");
    expect(decode).not.toHaveBeenCalled();

    img.complete = true;
    img.naturalWidth = 640;
    const pending = decodeArtImage(img);
    expect(decode).toHaveBeenCalledTimes(1);

    resolveDecode();
    await expect(pending).resolves.toBe("ready");
  });

  it("handles cached images that are already complete", async () => {
    const decode = vi.fn(async () => {});
    await expect(decodeArtImage({ complete: true, naturalWidth: 1280, decode })).resolves.toBe("ready");
    expect(decode).toHaveBeenCalledTimes(1);

    await expect(decodeArtImage({ complete: true, naturalWidth: 1280 })).resolves.toBe("ready");
  });

  it("keeps the error state for missing pixels or a rejected decode", async () => {
    await expect(decodeArtImage({ complete: true, naturalWidth: 0, decode: vi.fn() })).resolves.toBe("error");
    await expect(decodeArtImage({ complete: true, naturalWidth: 640, decode: () => Promise.reject(new Error("decode failed")) })).resolves.toBe("error");
  });

  it("resets readiness when the image source changes", () => {
    const ready: ArtLoad = { src: "/vehicles/one/card.webp", state: "ready" };
    expect(artLoadState(ready, "/vehicles/one/card.webp")).toBe("ready");
    expect(artLoadState(ready, "/vehicles/two/card.webp")).toBe("loading");

    const failed: ArtLoad = { src: "/vehicles/two/card.webp", state: "error" };
    expect(artLoadState(failed, "/vehicles/one/card.webp")).toBe("loading");

    const replaced: ArtLoad = { src: "/vehicles/two/card.webp", state: "ready" };
    expect(artLoadState(replaced, "/vehicles/two/card.webp")).toBe("ready");
    expect(artLoadState(replaced, "/vehicles/one/card.webp")).toBe("loading");
  });

  it("keeps the silhouette during rapid A → B → A replacements with pending decodes", async () => {
    function pendingImage() {
      let resolve!: () => void;
      const pending = new Promise<void>((done) => { resolve = done; });
      const image = Object.assign(new EventTarget(), {
        complete: true,
        naturalWidth: 640,
        decode: vi.fn(() => pending),
      });
      return {
        image,
        finish: async () => {
          resolve();
          await pending;
          await Promise.resolve();
        },
      };
    }

    const stateHook = vi.mocked(React.useState);
    const refHook = vi.mocked(React.useRef);
    const effectHook = vi.mocked(React.useEffect);
    let mounted: {
      key: React.Key | null;
      load?: ArtLoad;
      effectSource?: unknown;
      cleanup?: ReturnType<React.EffectCallback>;
    } | undefined;

    function render(src: string, image: ReturnType<typeof pendingImage>["image"]) {
      const element = VehicleArtImage({ src, kind: "coupe", imageClassName: "art", silhouetteClassName: "fallback" });
      const replaced = !mounted || mounted.key !== element.key;
      if (replaced) {
        mounted?.cleanup?.();
        mounted = { key: element.key };
      }
      const instance = mounted!;
      stateHook.mockImplementation(((initial: ArtLoad) => {
        instance.load ??= initial;
        return [instance.load, (next: ArtLoad) => { instance.load = next; }];
      }) as typeof React.useState);
      refHook.mockReturnValue({ current: image });
      let setup: React.EffectCallback | undefined;
      effectHook.mockImplementation((effect, deps) => {
        if (replaced || instance.effectSource !== deps?.[0]) {
          instance.effectSource = deps?.[0];
          setup = effect;
        }
      });

      const html = renderToStaticMarkup(element);
      if (setup) {
        instance.cleanup?.();
        instance.cleanup = setup();
      }
      return html;
    }

    function expectLoading(html: string) {
      expect(html).toContain('data-art-state="loading"');
      expect(html).toContain('class="fallback"');
      expect(html).not.toContain("art-silhouette-hidden");
    }

    const a = "/vehicles/one/card.webp";
    const b = "/vehicles/two/card.webp";
    const first = pendingImage();
    const second = pendingImage();
    const third = pendingImage();

    try {
      expectLoading(render(a, first.image));
      await first.finish();
      expect(render(a, first.image)).toContain('data-art-state="ready"');

      expectLoading(render(b, second.image));
      expect(second.image.decode).toHaveBeenCalledTimes(1);
      expectLoading(render(a, third.image));
      expect(third.image.decode).toHaveBeenCalledTimes(1);

      await second.finish();
      expectLoading(render(a, third.image));

      await third.finish();
      const html = render(a, third.image);
      expect(html).toContain('data-art-state="ready"');
      expect(html).toContain("art-silhouette-hidden");
    } finally {
      mounted?.cleanup?.();
      stateHook.mockRestore();
      refHook.mockRestore();
      effectHook.mockRestore();
    }
  });
});
