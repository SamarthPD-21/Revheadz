import { createElement, type AnimationEvent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { IgnitionButton } from "../components/IgnitionButton";
import { CruiseLoadOverlay } from "../components/LoadingStage";
import { createLoadTracker, loadView, pickDifferentSeed, PREPARE_STAGE } from "../components/cruise/loadProgress";
import { LowFreqStore } from "../lib/sim/LowFreqStore";

describe("cruise loading progress", () => {
  it("starts empty on the road", () => {
    expect(loadView({ road: 0, model: 0, sound: 0 })).toEqual({ share: 0, stage: "Laying the road" });
  });

  it("names the next thing still loading", () => {
    expect(loadView({ road: 1, model: 0.4, sound: 1 }).stage).toBe("Bringing the car out");
    expect(loadView({ road: 1, model: 1, sound: 0.5 }).stage).toBe("Loading the engine sounds");
    expect(loadView({ road: 1, model: 1, sound: 1 }).stage).toBe(PREPARE_STAGE);
  });

  it("reserves the last 15% for preparing the first frame", () => {
    const downloaded = loadView({ road: 1, model: 1, sound: 1 });
    expect(downloaded.share).toBeCloseTo(0.85, 10);
    expect(Math.floor(downloaded.share * 100)).toBe(85);
    const order = [
      { lighting: 0, audio: 0, compiled: 0 },
      { lighting: 1, audio: 0, compiled: 0 },
      { lighting: 1, audio: 1, compiled: 0 },
      { lighting: 1, audio: 1, compiled: 1 },
    ].map(m => loadView({ road: 1, model: 1, sound: 1, ...m, preparing: true }).share);
    for (let i = 1; i < order.length; i++) expect(order[i]).toBeGreaterThan(order[i - 1]);
    expect(order[3]).toBeLessThan(0.99 + 1e-9);
    expect(Math.round(order[3] * 100)).toBeLessThan(100);
  });

  it("reaches 100 only once the first frame is presented", () => {
    const all = { road: 1, model: 1, sound: 1, lighting: 1, audio: 1, compiled: 1, preparing: true };
    expect(loadView(all).share).toBeLessThan(1);
    expect(loadView({ ...all, presented: 0.99 }).share).toBeLessThan(1);
    expect(loadView({ ...all, presented: 1 })).toEqual({ share: 1, stage: "Almost ready" });
  });

  it("starts preparation at 85% when the optional download wait expires", () => {
    const v = loadView({ road: 1, model: 0.4, sound: 0, preparing: true });
    expect(v.stage).toBe(PREPARE_STAGE);
    expect(v.share).toBeCloseTo(0.85, 10);
    expect(Math.round(v.share * 100)).toBeLessThan(100);
  });

  it("climbs to 100 along the timeout path with downloads still incomplete", () => {
    const incomplete = { road: 1, model: 0.4, sound: 0.2, preparing: true };
    const views = [
      incomplete,
      { ...incomplete, lighting: 1 },
      { ...incomplete, lighting: 1, audio: 1 },
      { ...incomplete, lighting: 1, audio: 1, compiled: 1 },
      { ...incomplete, lighting: 1, audio: 1, compiled: 1, presented: 0.5 },
      { ...incomplete, lighting: 1, audio: 1, compiled: 1, presented: 1 },
    ].map(p => loadView(p));
    expect(views[0].share).toBeCloseTo(0.85, 10);
    for (let i = 1; i <= 3; i++) expect(views[i].share).toBeGreaterThan(views[i - 1].share);
    expect(views[4].share).toBeLessThan(1);
    expect(Math.round(views[4].share * 100)).toBeLessThan(100);
    expect(views[5]).toEqual({ share: 1, stage: "Almost ready" });
    for (const v of views.slice(0, 5)) expect(v.stage).toBe(PREPARE_STAGE);
  });

  it("never goes backwards through the tracker, including the timeout path", () => {
    const t = createLoadTracker();
    const timedOut = { road: 1, model: 0.4, sound: 0.2, preparing: true };
    const seq = [
      { road: 0.5, model: 0.2, sound: 0.1 },
      { road: 1, model: 0.4, sound: 0.2 },
      timedOut,
      { ...timedOut, lighting: 1 },
      { ...timedOut, lighting: 1, audio: 1 },
      { ...timedOut, lighting: 1, audio: 1, compiled: 1 },
      { ...timedOut, lighting: 1, audio: 1, compiled: 1, presented: 1 },
    ];
    let prev = 0;
    for (const p of seq) {
      const v = t.view(p);
      expect(v.share).toBeGreaterThanOrEqual(prev);
      prev = v.share;
    }
    expect(prev).toBe(1);
    expect(createLoadTracker().view({ road: 0, model: 0, sound: 0 }).share).toBe(0);
  });

  it("keeps the preparation stage once named", () => {
    const t = createLoadTracker();
    t.view({ road: 1, model: 1, sound: 1 });
    expect(t.view({ road: 1, model: 0.5, sound: 1, preparing: true }).stage).toBe(PREPARE_STAGE);
  });

  it("keeps the bar between 0 and 1 whatever it is fed", () => {
    const { share } = loadView({ road: 2, model: Number.NaN, sound: -1, compiled: 9, presented: Number.NaN });
    expect(share).toBeGreaterThanOrEqual(0);
    expect(share).toBeLessThanOrEqual(1);
  });

  it("picks a different road seed when a new road is requested", () => {
    const original = Math.random;
    Math.random = () => 0; // -> 1
    try {
      expect(pickDifferentSeed(1)).toBe(2);
      Math.random = () => 0.5; // -> 5000
      expect(pickDifferentSeed(1)).toBe(5000);
    } finally {
      Math.random = original;
    }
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

  it("clears only when the exiting overlay itself finishes animating", () => {
    const onClear = vi.fn();
    const props = { share: 1, stage: "Almost ready", onClear };
    const root = {};
    const end = (target: object) => ({ currentTarget: root, target }) as AnimationEvent<HTMLDivElement>;
    CruiseLoadOverlay(props).props.onAnimationEnd?.(end(root));
    const exiting = CruiseLoadOverlay({ ...props, out: true });
    exiting.props.onAnimationEnd(end({}));
    expect(onClear).not.toHaveBeenCalled();
    exiting.props.onAnimationEnd(end(root));
    expect(onClear).toHaveBeenCalledOnce();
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
