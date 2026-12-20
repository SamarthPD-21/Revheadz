export interface HeroSelection {
  index: number;
  src: string | null;
}

export async function decodeHeroArtwork(src: string): Promise<void> {
  const image = new window.Image();
  image.src = src;
  await image.decode();
}

export function createHeroSelection(
  cards: readonly string[],
  decode: (src: string) => Promise<void>,
  commit: (selection: HeroSelection) => void,
) {
  const artwork = new Map<string, Promise<string | null>>();
  let revision = 0;
  let disposed = false;

  function load(src: string): Promise<string | null> {
    const cached = artwork.get(src);
    if (cached) return cached;

    const pending = Promise.resolve().then(() => decode(src)).then(
      () => src,
      () => {
        artwork.delete(src);
        return null;
      },
    );
    artwork.set(src, pending);
    return pending;
  }

  return {
    async request(index: number) {
      if (disposed) return;
      const requested = ++revision;
      const src = await load(cards[index]);
      if (!disposed && requested === revision) commit({ index, src });
    },
    warm(index: number) {
      if (disposed) return;
      for (let n = Math.max(0, index - 1); n <= Math.min(cards.length - 1, index + 1); n++) {
        void load(cards[n]);
      }
    },
    dispose() {
      disposed = true;
      artwork.clear();
    },
  };
}
