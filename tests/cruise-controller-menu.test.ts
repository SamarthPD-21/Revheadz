import { afterEach, expect, it, vi } from "vitest";
import { controllerMenu } from "../components/cruise/controllerMenu";
import { PAD } from "../lib/cruise/gamepad";

afterEach(() => vi.unstubAllGlobals());

it("skips controls inside collapsed tiles even when they report layout rectangles", () => {
  const focusState: { current: unknown } = { current: null };
  class Details {
    open = false;
    parentElement = null;
    firstElementChild: Control | null = null;
  }
  class Control {
    parentElement: Details | null = null;
    disabled = false;
    contains(el: unknown) { return el === this; }
    matches() { return this.disabled; }
    getClientRects() { return [{}]; }
    focus() { focusState.current = this; }
    scrollIntoView() {}
  }
  const resume = new Control();
  const tile = new Details();
  const summary = new Control();
  summary.parentElement = tile;
  tile.firstElementChild = summary;
  const hiddenControl = new Control();
  hiddenControl.parentElement = tile;
  const disabled = new Control();
  disabled.disabled = true;
  const nextSummary = new Control();
  const stops = [resume, summary, hiddenControl, disabled, nextSummary];
  focusState.current = summary;
  vi.stubGlobal("HTMLDetailsElement", Details);
  vi.stubGlobal("HTMLInputElement", class {});
  vi.stubGlobal("document", {
    get activeElement() { return focusState.current; },
    querySelector: () => ({ querySelectorAll: () => stops }),
  });

  controllerMenu(PAD.south);
  expect(focusState.current).toBe(nextSummary);
  controllerMenu(PAD.north);
  expect(focusState.current).toBe(summary);
  tile.open = true;
  controllerMenu(PAD.east);
  expect(focusState.current).toBe(hiddenControl);
  controllerMenu(PAD.east);
  expect(focusState.current).toBe(nextSummary);
  controllerMenu(PAD.east);
  expect(focusState.current).toBe(resume);
  controllerMenu(PAD.west);
  expect(focusState.current).toBe(nextSummary);
});
