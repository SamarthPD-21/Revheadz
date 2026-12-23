import { recordDrive, saveJourney, type Drive, type Journey } from "../../lib/cruise/journey";
import { saveTiles } from "../../lib/cruise/tileCache";
import type { CruiseScene, Place } from "./scene";

/** While driving, everything is saved this often. */
export const SAVE_MS = 30_000;

/** The world you were in: its road, where you'd got to, and your trip so far. */
export interface SavedWorld {
  seed: number;
  place: Place;
  tripM: number;
  tripS: number;
}
export const WORLD_KEY = "revheadz:cruise-world";

export function loadWorld(): SavedWorld | null {
  try {
    const raw = localStorage.getItem(WORLD_KEY);
    return raw ? (JSON.parse(raw) as SavedWorld) : null;
  } catch {
    return null;
  }
}

export function saveWorld(w: SavedWorld | null) {
  try {
    if (w) localStorage.setItem(WORLD_KEY, JSON.stringify(w));
    else localStorage.removeItem(WORLD_KEY);
  } catch {
    /* not kept, still drives */
  }
}

export interface DriveSaverOptions {
  scene: Pick<CruiseScene, "timings" | "placeNow" | "trip" | "takeFreshTiles">;
  seed: number;
  /** A benchmark drives a road of its own, which is never the one to come back to. */
  bench: boolean;
  journey: Journey;
  drive: Drive;
  /** Seconds on the move this trip. */
  tripSeconds: () => number;
  /** Whether this start has been given up. */
  failed: () => boolean;
  /** Copies for the panel, made at each save. */
  onSaved: (drive: Drive, journey: Journey) => void;
  /** When the wait for the first timed save begins. */
  now: number;
}

/** Decides when a drive is saved, and saves it: the journey, the place on the road and its map. */
export class DriveSaver {
  private lastSave: number;

  constructor(private readonly options: DriveSaverOptions) {
    this.lastSave = options.now;
  }

  /** Once a frame. Only these timed saves put the next one off. */
  tick(now: number): void {
    if (now - this.lastSave <= SAVE_MS) return;
    this.lastSave = now;
    this.save();
  }

  save(): void {
    const { scene, seed, bench, journey, drive, tripSeconds, onSaved } = this.options;
    const saveAt = scene.timings.start();
    recordDrive(journey, drive);
    onSaved(
      { ...drive, places: [...drive.places], placeIds: [...drive.placeIds] },
      { ...journey, cars: { ...journey.cars }, places: { ...journey.places } },
    );
    saveJourney(undefined, journey);
    if (!bench) saveWorld({ seed, place: scene.placeNow, tripM: scene.trip, tripS: tripSeconds() });
    void saveTiles(seed, scene.takeFreshTiles());
    scene.timings.end("save", saveAt);
  }

  /** The page was hidden: it may never be shown again. */
  hidden(): void {
    if (!this.options.failed()) this.save();
  }

  /**
   * The drive is being left, by closing the page or moving on within the app. Nothing is saved before
   * the road was ready, nor after a start that was given up: that would save the start.
   */
  end({ ready, failed }: { ready: boolean; failed: boolean }): void {
    if (ready && !failed) this.save();
  }
}
