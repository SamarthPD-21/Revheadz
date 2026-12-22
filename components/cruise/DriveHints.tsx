"use client";

import { hintLabel, visibleHint, type HintDevice, type HintStatus, type ShownHint } from "./driveHints";
import styles from "./DriveHints.module.css";

interface DriveHintsProps {
  hint: ShownHint | null;
  loaded: boolean;
  paused: boolean;
  hidden: boolean;
  failed?: boolean;
  device?: HintDevice | null;
  /** Touch steering comes from tilting the phone. */
  tilt?: boolean;
}

export function DriveHints({ hint, loaded, paused, hidden, failed = false, device = "keyboard", tilt = false }: DriveHintsProps) {
  const shown = device ? visibleHint(hint, { loaded, paused, hidden, failed }) : null;
  if (!shown || !device) return null;
  const copy = hintLabel(shown, device, tilt);
  return (
    <aside className={styles.hint} role="status" aria-live="polite" aria-atomic="true" data-hint={shown} data-device={device}>
      <kbd className={styles.key}>{copy.keys}</kbd>
      <span className={styles.action}>{copy.action}</span>
    </aside>
  );
}

interface DriveHintControlsProps {
  status: HintStatus;
  onSkip: () => void;
  onReplay: () => void;
}

export function DriveHintControls({ status, onSkip, onReplay }: DriveHintControlsProps) {
  const note = status === "done" ? "Driving hints complete" : status === "skipped" ? "Driving hints skipped" : "Driving hints on";
  return (
    <div className={styles.controls} role="group" aria-label="Driving hints" data-drive-hint-controls="">
      <span className={styles.note}>{note}</span>
      <span className={styles.buttons}>
        <button type="button" className="chip" onClick={onSkip} disabled={status !== "active"}>Skip</button>
        <button type="button" className="chip" onClick={onReplay}>Replay</button>
      </span>
    </div>
  );
}
