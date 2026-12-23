"use client";

import { useSyncExternalStore } from "react";
import { saveFailure, subscribeSaveFailure, type FailureReason } from "../lib/save/store";

const MESSAGES: Record<FailureReason, string> = {
  full: "Storage is full. New progress may not be kept.",
  blocked: "This browser is blocking storage. Progress will not be kept.",
  newer: "This progress was saved by a newer version. Reload the page to continue.",
};

/** What the player has already been told and put away, for as long as the page is open. */
let dismissed: FailureReason | null = null;
const listeners = new Set<() => void>();

// kept up to date even while no notice is on screen; saving again is not a new reason
subscribeSaveFailure((failure) => {
  if (failure && failure.reason !== dismissed) dismissed = null;
});

function subscribe(changed: () => void): () => void {
  const stop = subscribeSaveFailure(changed);
  listeners.add(changed);
  return () => {
    stop();
    listeners.delete(changed);
  };
}

function reasonToShow(): FailureReason | null {
  const reason = saveFailure()?.reason ?? null;
  return reason === dismissed ? null : reason;
}

function dismiss(): void {
  dismissed = saveFailure()?.reason ?? null;
  listeners.forEach((changed) => changed());
}

/** One line saying that progress is not being kept, and why. Nothing while saving works. */
export function SaveNotice({ onDismiss }: { onDismiss?: () => void }) {
  const reason = useSyncExternalStore(subscribe, reasonToShow, () => null);
  if (!reason) return null;
  return (
    <div className="mb-4 flex items-center justify-between gap-3">
      <p role="status" className="min-w-0 text-sm text-zinc-300">{MESSAGES[reason]}</p>
      <button
        type="button"
        className="chip shrink-0"
        onClick={() => {
          dismiss();
          onDismiss?.();
        }}
      >
        Dismiss
      </button>
    </div>
  );
}
