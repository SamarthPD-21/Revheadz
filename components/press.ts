import type { MouseEvent, PointerEvent } from "react";

/**
 * Android pops a context menu after a long press, and the press it interrupts is cancelled:
 * the gas pedal let go while the thumb is still on it. A mouse's right click is left alone.
 */
export function blockTouchMenu(e: MouseEvent): void {
  const type = (e.nativeEvent as globalThis.PointerEvent).pointerType;
  // links and text fields keep theirs: open in a new tab, paste
  if ((e.target as HTMLElement).closest?.("a, input, textarea")) return;
  if (type === "touch" || type === "pen") e.preventDefault();
}

/**
 * Fires on finger/mouse *down* rather than click, so buttons work while another finger
 * is holding the throttle (mobile browsers often drop clicks during multitouch).
 * Keyboard activation (Enter/Space) still arrives as a click with detail 0.
 */
export function pressHandlers(action: () => void) {
  return {
    onPointerDown: (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      action();
    },
    onClick: (e: MouseEvent) => {
      if (e.detail === 0) action();
    },
  };
}
