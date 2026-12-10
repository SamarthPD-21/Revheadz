import { PAD } from "../../lib/cruise/gamepad";

function menuStop(el: HTMLElement): boolean {
  if (el.matches(":disabled") || el.getClientRects().length === 0) return false;
  let parent = el.parentElement;
  while (parent) {
    if (parent instanceof HTMLDetailsElement && !parent.open && !parent.firstElementChild?.contains(el)) return false;
    parent = parent.parentElement;
  }
  return true;
}

export function controllerMenu(pressed: number): void {
  const dialog = document.querySelector<HTMLDialogElement>(".cruise-menu[open]");
  if (!dialog) return;
  const focused = document.activeElement as HTMLElement | null;
  if (pressed & PAD.handbrake) {
    const section = focused?.closest<HTMLDetailsElement>("details[open]");
    if (section) {
      section.open = false;
      section.querySelector<HTMLElement>("summary")?.focus();
    } else dialog.querySelector<HTMLButtonElement>(".menu-resume")?.click();
    return;
  }
  if (pressed & PAD.up) {
    focused?.click();
    return;
  }
  const direction = pressed & (PAD.north | PAD.west) ? -1 : pressed & (PAD.south | PAD.east) ? 1 : 0;
  if (!direction) return;
  if (focused instanceof HTMLInputElement && focused.type === "range" && pressed & (PAD.west | PAD.east)) {
    if (direction > 0) focused.stepUp();
    else focused.stepDown();
    focused.dispatchEvent(new Event("input", { bubbles: true }));
    return;
  }
  const stops = dialog.querySelectorAll<HTMLElement>("button, input, select, summary");
  let current = -1;
  let first = -1;
  let last = -1;
  let next = -1;
  for (let i = 0; i < stops.length; i++) {
    const el = stops[i];
    if (!menuStop(el)) continue;
    if (first < 0) first = i;
    last = i;
    if (el === focused) current = i;
    if (current >= 0 && i > current && next < 0) next = i;
  }
  if (direction > 0) stops[next >= 0 ? next : first]?.focus();
  else {
    let previous = last;
    for (let i = 0; i < current; i++) {
      if (menuStop(stops[i])) previous = i;
    }
    stops[previous]?.focus();
  }
  (document.activeElement as HTMLElement | null)?.scrollIntoView({ block: "nearest" });
}
