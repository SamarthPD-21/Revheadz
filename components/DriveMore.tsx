"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

/**
 * The header's secondary controls. On a computer they sit in the header as they always have;
 * on a phone they fold behind one menu button and open as a list under it, so the road stays clear.
 */
export function DriveMore({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div ref={root} className="drive-more" data-open={open ? "1" : undefined}>
      <button type="button" className="drive-more-btn" aria-expanded={open} aria-controls={id} aria-label={open ? "Close the menu" : "Menu"} onClick={() => setOpen((o) => !o)}>
        <svg viewBox="0 0 20 20" className="h-5 w-5" aria-hidden>
          {open ? (
            <path d="M5 5l10 10M15 5L5 15" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
          ) : (
            <path d="M3.5 6h13M3.5 10h13M3.5 14h13" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" />
          )}
        </svg>
      </button>
      <div
        id={id}
        className="drive-more-items"
        onClick={(e) => {
          // a picked action closes the list; the sound source switch stays open to compare
          const hit = (e.target as HTMLElement).closest("button, a");
          if (hit && !hit.closest("[data-keep-open]")) setOpen(false);
        }}
      >
        {children}
      </div>
    </div>
  );
}
