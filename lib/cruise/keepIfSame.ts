/** A state updater that returns the previous object when every field matches, so React skips the commit. */
export function keepIfSame<T extends object>(next: T): (prev: T) => T {
  return (prev) => {
    for (const k in next) if (prev[k] !== next[k]) return next;
    return prev;
  };
}
