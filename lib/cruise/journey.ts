export const JOURNEY_KEY = "revheadz:journey";
export const MILESTONES = [10, 50, 100, 500, 1000] as const;
export const ACCENTS = [
  { id: "original", name: "Factory", color: "", seconds: 0 },
  { id: "sage", name: "Sage", color: "#a8c9aa", seconds: 60 },
  { id: "amber", name: "Golden hour", color: "#edbf79", seconds: 180 },
  { id: "ice", name: "Glacier", color: "#a4d8ed", seconds: 300 },
] as const;
export interface Drive {
  car: string;
  metres: number;
  seconds: number;
  topKmh: number;
  bestFlow: number;
  places: string[];
  placeIds: string[];
}
export interface Journey {
  version: 1;
  cars: Record<string, number>;
  longestKm: number;
  places: Record<string, string>;
  bestFlow: number;
  accent: string;
  lastDrive: Drive | null;
}
const positive = (v: unknown): number => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
const record = (v: unknown): Record<string, unknown> => v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
export function migrateJourney(raw: unknown, odometers: unknown = {}): Journey {
  const saved = record(raw);
  const cars: Record<string, number> = Object.create(null);
  for (const [id, km] of Object.entries(record(odometers))) cars[id] = positive(km);
  for (const [id, km] of Object.entries(record(saved.cars))) cars[id] = Math.max(cars[id] ?? 0, positive(km));
  const places: Record<string, string> = Object.create(null);
  for (const [id, name] of Object.entries(record(saved.places))) if (typeof name === "string") places[id] = name.slice(0, 160);
  const bestFlow = positive(saved.bestFlow);
  const accent = ACCENTS.find((a) => a.id === saved.accent && bestFlow >= a.seconds)?.id ?? "original";
  const d = record(saved.lastDrive);
  const lastDrive = typeof d.car === "string" ? { car: d.car, metres: positive(d.metres), seconds: positive(d.seconds), topKmh: positive(d.topKmh), bestFlow: positive(d.bestFlow), placeIds: Array.isArray(d.placeIds) ? d.placeIds.filter((p): p is string => typeof p === "string").slice(0, 1000) : [], places: Array.isArray(d.places) ? d.places.filter((p): p is string => typeof p === "string").slice(0, 1000) : [] } : null;
  return { version: 1, cars, longestKm: positive(saved.longestKm), places, bestFlow, accent, lastDrive };
}
export function totalKm(j: Journey): number { return Object.values(j.cars).reduce((a, b) => a + b, 0); }
export function newDrive(car: string): Drive { return { car, metres: 0, seconds: 0, topKmh: 0, bestFlow: 0, places: [], placeIds: [] }; }
export function advanceJourney(j: Journey, d: Drive, carId: string, speedKmh: number, dt: number): void {
  if (!Number.isFinite(speedKmh) || !Number.isFinite(dt) || dt <= 0) return;
  const speed = Math.abs(speedKmh);
  const metres = speed / 3.6 * dt;
  j.cars[carId] = (j.cars[carId] ?? 0) + metres / 1000;
  d.metres += metres;
  if (speed > 1) d.seconds += dt;
  d.topKmh = Math.max(d.topKmh, speed);
}
export function recordDrive(j: Journey, d: Drive): void {
  j.longestKm = Math.max(j.longestKm, d.metres / 1000);
  j.bestFlow = Math.max(j.bestFlow, d.bestFlow);
  if (d.metres >= 5000) j.lastDrive = d;
}
export function crossedMilestone(before: number, after: number): number {
  let crossed = 0;
  for (const km of MILESTONES) if (before < km && after >= km) crossed = km;
  return crossed;
}
export class Flow {
  value = 0;
  streak = 0;
  best = 0;
  private speed = 0;
  private steer = 0;
  private ready = false;
  private unsettled = 0;
  step(dt: number, speed: number, advice: number, steer: number, safe: boolean, impact: boolean): void {
    if (!(dt > 0) || dt > 0.25) { this.ready = false; return; }
    const smooth = this.ready && Math.abs(speed - this.speed) / dt < 9 && Math.abs(steer - this.steer) / dt < 1.6;
    const near = speed >= Math.max(20, advice * 0.55) && speed <= advice * 1.12;
    this.speed = speed; this.steer = steer; this.ready = true;
    if (impact) { this.unsettled = 0; this.streak = 0; this.value *= Math.exp(-dt * 8); }
    else if (safe && smooth && near) { this.unsettled = 0; this.streak += dt; this.value = Math.min(1, this.value + dt / 30); }
    else { this.unsettled += dt; if (this.unsettled > 3) this.streak = 0; this.value = Math.max(0, this.value - dt / 12); }
    this.best = Math.max(this.best, this.streak);
  }
}
export function driveSummary(d: Drive): string {
  const minutes = Math.floor(d.seconds / 60);
  const time = `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
  return `${d.car} · ${ (d.metres / 1000).toFixed(1)} km · ${time} · avg ${d.seconds > 0 ? Math.round(d.metres / d.seconds * 3.6) : 0} km/h · top ${Math.round(d.topKmh)} km/h · ${d.places.length} places · best flow ${Math.floor(d.bestFlow)}s`;
}

export function loadJourney(storage: Pick<Storage, "getItem">): Journey {
  let saved: unknown = null, odometers: unknown = null;
  try { saved = JSON.parse(storage.getItem(JOURNEY_KEY) ?? "null"); } catch {}
  try { odometers = JSON.parse(storage.getItem("revheadz:odometer") ?? "null"); } catch {}
  return migrateJourney(saved, odometers);
}
export function saveJourney(storage: Pick<Storage, "setItem">, journey: Journey): void {
  try { storage.setItem(JOURNEY_KEY, JSON.stringify(journey)); } catch {}
}
