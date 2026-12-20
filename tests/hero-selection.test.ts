import { describe, expect, it, vi } from "vitest";
import { createHeroSelection, type HeroSelection } from "../components/heroSelection";

function deferred() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function setup() {
  const cards = ["a.webp", "b.webp", "c.webp", "d.webp", "e.webp"];
  const decodes = cards.map(() => deferred());
  const decode = vi.fn((src: string) => decodes[cards.indexOf(src)].promise);
  let displayed: HeroSelection = { index: 0, src: cards[0] };
  const commit = vi.fn((next: HeroSelection) => { displayed = next; });
  const selection = createHeroSelection(cards, decode, commit);
  return { selection, cards, decodes, decode, commit, display: () => displayed };
}

describe("hero artwork selection", () => {
  it("keeps the first display available and commits only the latest decoded selection", async () => {
    const { selection, cards, decodes, commit, display } = setup();
    const initial = selection.request(0);
    const b = selection.request(1);
    const c = selection.request(2);

    expect(display()).toEqual({ index: 0, src: cards[0] });
    expect(commit).not.toHaveBeenCalled();
    decodes[2].resolve();
    await c;
    expect(display()).toEqual({ index: 2, src: cards[2] });

    decodes[0].resolve();
    decodes[1].resolve();
    await Promise.all([initial, b]);
    expect(commit).toHaveBeenCalledExactlyOnceWith({ index: 2, src: cards[2] });
  });

  it("commits the requested index with a silhouette on decode failure", async () => {
    const { selection, decodes, display } = setup();
    const b = selection.request(1);
    const c = selection.request(2);
    decodes[2].reject(new Error("Invalid artwork"));
    await c;
    expect(display()).toEqual({ index: 2, src: null });

    decodes[1].resolve();
    await b;
    expect(display()).toEqual({ index: 2, src: null });
  });

  it("keeps the displayed car while a superseded decode finishes before the latest one", async () => {
    const { selection, cards, decodes, commit, display } = setup();
    const b = selection.request(1);
    const c = selection.request(2);
    decodes[1].resolve();
    await b;
    expect(display()).toEqual({ index: 0, src: cards[0] });
    expect(commit).not.toHaveBeenCalled();
    decodes[2].resolve();
    await c;
    expect(display()).toEqual({ index: 2, src: cards[2] });
  });

  it("cancels a pending selection when the displayed car is requested again", async () => {
    const { selection, cards, decodes, commit, display } = setup();
    const initial = selection.request(0);
    decodes[0].resolve();
    await initial;
    commit.mockClear();

    const b = selection.request(1);
    await selection.request(0);
    decodes[1].reject(new Error("Late failure"));
    await b;

    expect(display()).toEqual({ index: 0, src: cards[0] });
    expect(commit).toHaveBeenCalledExactlyOnceWith({ index: 0, src: cards[0] });
  });

  it("ignores successful and failed decodes after unmount", async () => {
    const { selection, decodes, commit, decode } = setup();
    const b = selection.request(1);
    const c = selection.request(2);
    selection.dispose();
    decodes[1].resolve();
    decodes[2].reject(new Error("Late failure"));
    await Promise.all([b, c]);
    expect(commit).not.toHaveBeenCalled();

    await selection.request(3);
    selection.warm(4);
    expect(decode).toHaveBeenCalledTimes(2);
  });

  it("resumes the requested car after replacing the controller", async () => {
    const { selection, cards, decodes, commit, display } = setup();
    const b = selection.request(1);
    decodes[1].resolve();
    await b;
    const c = selection.request(2);

    selection.dispose();
    const freshDecode = deferred();
    const replacement = createHeroSelection([...cards], () => freshDecode.promise, commit);
    const resumed = replacement.request(2);

    decodes[2].resolve();
    await c;
    expect(display()).toEqual({ index: 1, src: cards[1] });

    freshDecode.resolve();
    await resumed;
    expect(display()).toEqual({ index: 2, src: cards[2] });
    expect(commit).toHaveBeenCalledTimes(2);
  });

  it("warms only the intended car and its neighbors, sharing the decode with selection", async () => {
    const { selection, cards, decodes, decode, commit } = setup();
    selection.warm(2);
    selection.warm(2);
    const c = selection.request(2);
    await Promise.resolve();
    expect(decode.mock.calls).toEqual([[cards[1]], [cards[2]], [cards[3]]]);
    expect(commit).not.toHaveBeenCalled();
    decodes[2].resolve();
    await c;
    expect(commit).toHaveBeenCalledExactlyOnceWith({ index: 2, src: cards[2] });
    decodes[1].resolve();
    decodes[3].resolve();
  });

  it("retries artwork when an earlier selection decode failed", async () => {
    const { selection, cards, decodes, decode, display } = setup();
    const b = selection.request(1);
    decodes[1].reject(new Error("Temporary failure"));
    await b;
    expect(display()).toEqual({ index: 1, src: null });
    decode.mockResolvedValueOnce(undefined);
    await selection.request(1);
    expect(display()).toEqual({ index: 1, src: cards[1] });
  });
});
