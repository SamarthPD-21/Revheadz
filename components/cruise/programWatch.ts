export type ProgramLike = { id: number; name: string; cacheKey: string };
export type NewProgram = { id: number; name: string; cacheKey: string; frame: number; afterLoad: boolean };

/** ?debug only: notes every shader program that appears in the renderer, and whether it was built after loading finished. */
export class ProgramWatch {
  /** Programs created after `baseline()`, oldest first. */
  readonly late: NewProgram[] = [];
  private seen = 0;
  private loaded = false;
  private readonly ids = new Set<number>();

  /** Loading is over: anything built from now on is a hitch the warm-up missed. */
  baseline(programs: readonly ProgramLike[] | null | undefined): void {
    this.poll(programs, 0);
    this.loaded = true;
  }

  /** Cheap per frame: only scans when the program count changed. */
  poll(programs: readonly ProgramLike[] | null | undefined, frame: number): void {
    const n = programs?.length ?? 0;
    if (!programs || n === this.seen) return;
    for (const p of programs) {
      if (this.ids.has(p.id)) continue;
      this.ids.add(p.id);
      if (this.loaded) this.late.push({ id: p.id, name: p.name, cacheKey: p.cacheKey, frame, afterLoad: true });
    }
    this.seen = n;
  }
}
