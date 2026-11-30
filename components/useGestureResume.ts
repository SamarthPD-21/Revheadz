"use client";

import { useEffect, useRef } from "react";

/**
 * Calls `resume` at the end of every tap, click or key press on the page.
 *
 * Our buttons act on pointerdown so they answer while another finger holds a pedal, but on iOS a
 * finger going down isn't a gesture that may start sound: only the lift is. So the sound unlocked
 * on the press can stay silent until something resumes it from a lift; this does that, and also
 * brings sound back after a call, the lock screen or an app switch, which iOS only allows from a tap.
 * `resume` must be cheap and do nothing when the sound is already playing or was never started.
 */
export function useGestureResume(resume: () => void): void {
  const ref = useRef(resume);
  useEffect(() => {
    ref.current = resume;
  });
  useEffect(() => {
    const on = (e: Event) => {
      if (!(e as KeyboardEvent).repeat) ref.current();
    };
    const opts = { capture: true, passive: true } as const;
    document.addEventListener("touchend", on, opts);
    document.addEventListener("click", on, opts);
    document.addEventListener("keydown", on, opts);
    return () => {
      document.removeEventListener("touchend", on, opts);
      document.removeEventListener("click", on, opts);
      document.removeEventListener("keydown", on, opts);
    };
  }, []);
}
