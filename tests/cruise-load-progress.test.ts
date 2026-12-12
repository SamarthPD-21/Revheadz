import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { IgnitionButton } from "../components/IgnitionButton";
import { CruiseLoadOverlay } from "../components/LoadingStage";
import { loadView } from "../components/cruise/loadProgress";
import { LowFreqStore } from "../lib/sim/LowFreqStore";

describe("cruise loading progress", () => {
  it("starts empty on the road", () => {
    expect(loadView({ road: 0, model: 0, sound: 0 })).toEqual({ share: 0, stage: "Laying the road" });
  });

  it("names the next thing still loading", () => {
    expect(loadView({ road: 1, model: 0.4, sound: 1 }).stage).toBe("Bringing the car out");
    expect(loadView({ road: 1, model: 1, sound: 0.5 }).stage).toBe("Loading the engine sounds");
    expect(loadView({ road: 1, model: 1, sound: 1 })).toEqual({ share: 1, stage: "Almost ready" });
  });

  it("keeps the bar between 0 and 1 whatever it is fed", () => {
    const { share } = loadView({ road: 2, model: Number.NaN, sound: -1 });
    expect(share).toBeGreaterThanOrEqual(0);
    expect(share).toBeLessThanOrEqual(1);
  });

  it("weights the road most", () => {
    expect(loadView({ road: 1, model: 0, sound: 0 }).share).toBeGreaterThan(loadView({ road: 0, model: 1, sound: 0 }).share);
  });

  it("keeps progress readable as the startup overlay exits", () => {
    const html = renderToStaticMarkup(createElement(CruiseLoadOverlay, {
      name: "Test car",
      share: 0.7,
      stage: "Loading the engine sounds",
      out: true,
    }));
    expect(html).toContain('data-out="1"');
    expect(html).toContain('aria-valuenow="70"');
    expect(html).toContain('role="status">Loading the engine sounds');
  });

  it.each([false, true])("renders a native disabled Start when blocked (compact: %s)", (compact) => {
    const props = {
      store: new LowFreqStore(),
      onPress: () => undefined,
      pending: false,
      subscribe: () => () => undefined,
      compact,
    };
    const blocked = renderToStaticMarkup(createElement(IgnitionButton, { ...props, disabled: true }));
    expect(blocked).toContain('disabled=""');
    expect(blocked).toContain('aria-label="Start engine (I)"');
    expect(renderToStaticMarkup(createElement(IgnitionButton, props))).not.toContain("disabled");
  });
});
