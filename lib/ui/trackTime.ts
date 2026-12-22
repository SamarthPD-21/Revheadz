import { readSlot, writeSlot } from "../save/store";
import { trackTimeSlot } from "../save/track";

/** The strip's time of day: tonight's floodlit strip, or golden hour with the sun going down. */
export type TimeOfDay = "night" | "dusk";

/** The time of day the strip is drawn at, remembered on this device. Night unless chosen otherwise. */
export function loadTrackTime(): TimeOfDay {
  return readSlot(trackTimeSlot).value;
}

export function saveTrackTime(t: TimeOfDay) {
  writeSlot(trackTimeSlot, t);
}
