import { describe, expect, it, vi } from "vitest";
import { canOpenCruisePause, cruiseEscapeAction, handlePickerEscape } from "../components/cruise/CruiseView";
import { handlePauseEscape } from "../components/cruise/SettingsPanel";

function escape({ target = null, ...overrides }: Partial<KeyboardEvent> = {}) {
  const event = new Event("keydown", { cancelable: true });
  Object.defineProperty(event, "target", { value: target });
  return Object.assign(event, { key: "Escape", ...overrides }) as KeyboardEvent;
}

function surface({ fullscreen = false, dialogOpen = false, pickerOpen = false } = {}) {
  return {
    ownerDocument: { fullscreenElement: fullscreen ? {} : null },
    querySelector: (selector: string) => {
      if (selector === ".picker-panel[role='dialog']") return pickerOpen ? {} : null;
      if (selector === "dialog[open], [role='dialog']") return (dialogOpen || pickerOpen) ? {} : null;
      if (selector === "dialog[open]") return dialogOpen ? {} : null;
      return null;
    },
    contains: () => true,
  } as unknown as HTMLDialogElement;
}

describe("Cruise Escape precedence", () => {
  it("opens pause only when the driver has control", () => {
    expect(canOpenCruisePause(escape(), surface())).toBe(true);
    expect(canOpenCruisePause(escape(), surface({ dialogOpen: true }))).toBe(false);
    expect(canOpenCruisePause(escape(), surface({ fullscreen: true }))).toBe(false);
    const search = { closest: () => ({}) } as unknown as Element;
    expect(canOpenCruisePause(escape({ target: search }), surface())).toBe(false);
  });

  it("gives an open vehicle picker plain Escape before pause, wherever focus sits", () => {
    const search = { closest: () => ({}) } as unknown as Element;
    const option = { closest: () => null } as unknown as Element;
    for (const target of [search, option, null]) {
      const e = escape({ target });
      const close = vi.fn();
      const stop = vi.spyOn(e, "stopPropagation");
      expect(cruiseEscapeAction(e, surface({ pickerOpen: true }))).toBe("close-picker");
      expect(handlePickerEscape(e, surface({ pickerOpen: true }), close)).toBe(true);
      expect(close).toHaveBeenCalledTimes(1);
      expect(stop).toHaveBeenCalledTimes(1);
      expect(e.defaultPrevented).toBe(true);
    }
    expect(cruiseEscapeAction(escape(), surface())).toBe("open-pause");
  });

  it("closes the picker on plain Escape after focus moves into the options (V then Tab then Escape)", () => {
    const option = { closest: () => null } as unknown as Element;
    const e = escape({ target: option });
    const close = vi.fn();
    const local = vi.fn();
    expect(handlePickerEscape(e, surface({ pickerOpen: true }), close)).toBe(true);
    if (!e.cancelBubble) local();
    expect(close).toHaveBeenCalledTimes(1);
    expect(local).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(true);
  });

  it("does not close an open vehicle picker on modified Escape", () => {
    const search = { closest: () => ({}) } as unknown as Element;
    for (const flag of ["shiftKey", "altKey", "ctrlKey", "metaKey", "repeat", "isComposing"] as const) {
      const e = escape({ [flag]: true, target: search });
      const close = vi.fn();
      const stop = vi.spyOn(e, "stopPropagation");
      expect(cruiseEscapeAction(e, surface({ pickerOpen: true }))).toBe("none");
      expect(handlePickerEscape(e, surface({ pickerOpen: true }), close)).toBe(true);
      expect(close).not.toHaveBeenCalled();
      expect(stop).toHaveBeenCalledTimes(1);
      expect(e.defaultPrevented).toBe(true);
    }
  });

  it("keeps a focused picker search field open on Shift+Escape", () => {
    const search = { closest: () => ({}) } as unknown as Element;
    const e = escape({ shiftKey: true, target: search });
    const close = vi.fn();
    const local = vi.fn(); // local field handler would wrongly close
    expect(handlePickerEscape(e, surface({ pickerOpen: true }), close)).toBe(true);
    if (!e.cancelBubble) local();
    expect(close).not.toHaveBeenCalled();
    expect(local).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(true);
  });

  it("leaves a closed picker to the ordinary path", () => {
    const close = vi.fn();
    expect(handlePickerEscape(escape(), surface(), close)).toBe(false);
    expect(close).not.toHaveBeenCalled();
  });

  it("keeps fullscreen Escape from the open picker's search handler without blocking the browser", () => {
    const search = { closest: () => ({}) } as unknown as Element;
    const close = vi.fn();
    const local = vi.fn(); // the picker's own field handler closes unconditionally
    const e = escape({ target: search });
    const stop = vi.spyOn(e, "stopPropagation");
    const root = surface({ pickerOpen: true, fullscreen: true });
    expect(cruiseEscapeAction(e, root)).toBe("none");
    expect(handlePickerEscape(e, root, close)).toBe(true);
    if (!e.cancelBubble) local();
    expect(stop).toHaveBeenCalledTimes(1);
    expect(local).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false); // native fullscreen dismissal is untouched
  });

  it("gives an open pause dialog Escape before a picker behind it (V, Tab, O, Escape)", () => {
    const option = { closest: () => null } as unknown as Element;
    const e = escape({ target: option });
    const close = vi.fn();
    const stop = vi.spyOn(e, "stopPropagation");
    const root = surface({ pickerOpen: true, dialogOpen: true });
    expect(cruiseEscapeAction(e, root)).toBe("none");
    expect(handlePickerEscape(e, root, close)).toBe(false);
    expect(close).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();
    expect(e.defaultPrevented).toBe(false);
    expect(canOpenCruisePause(e, root)).toBe(false);
  });

  it.each(["repeat", "altKey", "ctrlKey", "metaKey", "shiftKey", "isComposing"] as const)(
    "ignores Escape with %s and suppresses native dialog cancellation",
    (flag) => {
      const e = escape({ [flag]: true });
      expect(canOpenCruisePause(e, surface())).toBe(false);
      handlePauseEscape(e, surface());
      expect(e.defaultPrevented).toBe(true);
    },
  );

  it("leaves fullscreen Escape and ordinary dialog cancellation to the browser", () => {
    const fullscreenEscape = escape();
    handlePauseEscape(fullscreenEscape, surface({ fullscreen: true }));
    expect(fullscreenEscape.defaultPrevented).toBe(false);

    const dialogEscape = escape();
    handlePauseEscape(dialogEscape, surface());
    expect(dialogEscape.defaultPrevented).toBe(false);
  });

  it("honors a child that consumed Escape before collapsing its section", () => {
    const focus = vi.fn();
    const section = { open: true, querySelector: () => ({ focus }) };
    const target = { closest: () => section } as unknown as Element;
    const searchEscape = escape({ target });
    searchEscape.preventDefault();

    expect(canOpenCruisePause(searchEscape, surface())).toBe(false);
    handlePauseEscape(searchEscape, surface());
    expect(section.open).toBe(true);
    expect(focus).not.toHaveBeenCalled();

    const sectionEscape = escape({ target });
    handlePauseEscape(sectionEscape, surface());
    expect(sectionEscape.defaultPrevented).toBe(true);
    expect(section.open).toBe(false);
    expect(focus).toHaveBeenCalledTimes(1);
  });
});
