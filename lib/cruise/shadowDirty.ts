/** Remembers the inputs of the last shadow render and says whether the next one could differ. */
export class ShadowDirty {
  private readonly last: Float64Array;
  private valid = false;

  constructor(size: number) {
    this.last = new Float64Array(size);
  }

  /** True when any input differs from the last call (or none was recorded); records the new inputs. */
  changed(inputs: ArrayLike<number>): boolean {
    let same = this.valid;
    for (let i = 0; i < this.last.length; i++) {
      if (this.last[i] !== inputs[i]) same = false;
      this.last[i] = inputs[i];
    }
    this.valid = true;
    return !same;
  }

  /** Forget the record: the next call reports a change. */
  reset(): void {
    this.valid = false;
  }
}
