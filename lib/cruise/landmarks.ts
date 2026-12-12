import { mulberry32 } from "./noise";
import type { Drive, Journey } from "./journey";
import type { Landscape } from "./terrain";
import { bridgeAt } from "./verge";
export const LANDMARK_SPACING = 1800;
export type LandmarkKind = "Summit" | "Bridge" | "Lake" | "Viewpoint" | "Village";
export interface Landmark { id: string; name: string; kind: LandmarkKind; s: number; elevation: number; x: number; z: number; heading: number }
const NAMES = ["Avel", "Brume", "Serein", "Lumière", "Orme", "Aubier", "Vallon", "Cèdre", "Roselin", "Aurore", "Ardoise", "Bellecombe"];
export function landmarkName(seed: number, index: number, kind: LandmarkKind): string {
  const random = mulberry32((seed ^ Math.imul(index + 1, 0x45d9f3b)) >>> 0);
  const name = `${NAMES[Math.floor(random() * NAMES.length)]}-${NAMES[Math.floor(random() * NAMES.length)].toLowerCase()}`;
  return `${kind === "Summit" ? "Col de" : kind === "Bridge" ? "Pont de" : kind === "Lake" ? "Lac de" : kind === "Village" ? "Hameau de" : "Belvédère de"} ${name}`;
}
export function landmarkFor(land: Landscape, index: number): Landmark {
  const work = landmarkSteps(land, index);
  let result = work.next();
  while (!result.done) result = work.next();
  return result.value;
}
export function *landmarkSteps(land: Landscape, index: number): Generator<void, Landmark> {
  const end = (index + 1) * LANDMARK_SPACING + 2400;
  while (land.road.length < end) {
    land.road.ensure(Math.min(end, land.road.length + 128));
    yield;
  }
  let s = index * LANDMARK_SPACING + 900;
  let kind: LandmarkKind = "Viewpoint";
  const phase = index % 10;
  const hills = (x: number, z: number) => land.hills(x, z);
  const support = (x: number, z: number) => land.supportHeight(x, z);
  if (phase === 4) {
    kind = "Summit";
    let highest = -Infinity;
    for (let at = index * LANDMARK_SPACING; at < (index + 1) * LANDMARK_SPACING; at += 60) {
      yield;
      const p = land.road.at(at);
      if (p.y > highest) { highest = p.y; s = at; }
    }
  } else if (phase === 9) {
    let best = 3;
    for (let at = index * LANDMARK_SPACING + 240; at < (index + 1) * LANDMARK_SPACING - 240; at += 120) {
      yield;
      const lots = villageLots(land, at);
      if (lots.length > best) { best = lots.length; s = at; kind = "Village"; }
      if (best === 12) break;
    }
  }
  else {
    for (let at = index * LANDMARK_SPACING + 240; at < (index + 1) * LANDMARK_SPACING - 240; at += 120) {
      yield;
      const p = land.road.at(at);
      if (bridgeAt(p, hills, support) && bridgeAt(land.road.at(at + 120), hills, support)) { s = at; kind = "Bridge"; break; }
      const rx = -Math.sin(p.heading), rz = Math.cos(p.heading);
      if (hills(p.x + rx * 120, p.z + rz * 120) + support(p.x + rx * 120, p.z + rz * 120) < -2) { s = at; kind = "Lake"; break; }
    }
  }
  const p = land.road.at(s);
  return { id: `${land.seed}:${index}`, kind, name: landmarkName(land.seed, index, kind), s, elevation: Math.round(p.y), x: p.x, z: p.z, heading: p.heading };
}
export function landmarkLabel(p: Landmark): string { return `${p.kind} · ${p.name}${p.kind === "Summit" ? ` · ${p.elevation.toLocaleString("en-US")} m` : ""}`; }

export function villageLots(land: Landscape, s: number): { x: number; y: number; z: number; heading: number }[] {
  const lots = [];
  for (let i = 0; i < 12; i++) {
    const at = s + (Math.floor(i / 2) - 3) * 28;
    const p = land.road.at(at);
    const d = (i % 2 ? -1 : 1) * (24 + i % 3 * 9);
    const x = p.x - Math.sin(p.heading) * d, z = p.z + Math.cos(p.heading) * d;
    const y = land.height(x, z, Math.abs(d), p.y, 4, at);
    if (y < 2 || Math.abs(y - p.y) > 20) continue;
    lots.push({ x, y, z, heading: p.heading });
  }
  return lots;
}

export function approachingLandmark(distance: number, forward: boolean): boolean {
  return forward && distance > 0 && distance <= 120;
}

export function passLandmarks(journey: Journey, drive: Drive, landmarks: readonly Landmark[], previousS: number, s: number, onRoad: boolean, reverse = false): Landmark | null {
  if (!onRoad || reverse || s <= previousS || s - previousS >= 100) return null;
  let discovery: Landmark | null = null;
  for (const place of landmarks) {
    if (place.s <= previousS || place.s > s) continue;
    const visited = drive.placeIds.includes(place.id);
    const discovered = Object.hasOwn(journey.places, place.id);
    if (visited && discovered) continue;
    const label = landmarkLabel(place);
    if (!visited) { drive.placeIds.push(place.id); drive.places.push(label); }
    if (!discovered) { journey.places[place.id] = label; discovery = place; }
  }
  return discovery;
}

const ENTER_MS = 160;
const HOLD_MS = 3500;
const EXIT_MS = 220;
const GAP_MS = 800;

export class JourneyAnnouncements {
  private readonly pending: { text: string; discovery: boolean }[] = [];
  private activeUntil = 0;
  private nextAt = 0;
  private activeText: string | null = null;

  constructor(private readonly present: (text: string | null) => void) {}

  enqueue(text: string, discovery = false): void {
    if (text === this.activeText || this.pending.some((item) => item.text === text)) return;
    let at = this.pending.length;
    if (discovery) {
      at = 0;
      while (this.pending[at]?.discovery) at++;
    }
    if (at >= 2) return;
    if (this.pending.length === 2) this.pending.pop();
    this.pending.splice(at, 0, { text, discovery });
  }

  update(now: number, suppressed: boolean): void {
    if (this.activeUntil && (suppressed || now >= this.activeUntil)) {
      this.activeUntil = 0;
      this.nextAt = now + (suppressed ? 0 : EXIT_MS) + GAP_MS;
      this.activeText = null;
      this.present(null);
    }
    if (suppressed || this.activeUntil || now < this.nextAt || !this.pending.length) return;
    const next = this.pending.shift()!;
    this.activeUntil = now + ENTER_MS + HOLD_MS;
    this.activeText = next.text;
    this.present(next.text);
  }

  reset(): void {
    this.pending.length = 0;
    this.activeUntil = 0;
    this.nextAt = 0;
    this.activeText = null;
    this.present(null);
  }
}
