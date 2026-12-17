import { afterEach, describe, expect, it, vi } from "vitest";
import { copyText, shareOrCopy } from "../lib/ui/share";

const challenge = {
  title: "Revheadz drag challenge",
  text: "12.340 s at 180 km/h. Beat it:",
  url: "https://revheadz.example/drag#c=a-b_1",
};
const challengeText = `${challenge.text} ${challenge.url}`;
const invite = "https://revheadz.example/drag?room=TEST";
const summary = "Revheadz · Supra · 5.1 km · 0h 4m · avg 77 km/h · top 90 km/h · 1 places · best flow 15s";

afterEach(() => vi.unstubAllGlobals());

describe("shareOrCopy", () => {
  it("passes the exact native challenge payload through without copying", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    const writeText = vi.fn();
    vi.stubGlobal("navigator", { share, clipboard: { writeText } });

    await expect(shareOrCopy(challenge, challengeText)).resolves.toEqual({ status: "shared" });
    expect(share).toHaveBeenCalledExactlyOnceWith(challenge);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("shares the exact summary with a native API even without a clipboard", async () => {
    const share = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { share });

    await expect(shareOrCopy({ text: summary }, summary)).resolves.toEqual({ status: "shared" });
    expect(share).toHaveBeenCalledExactlyOnceWith({ text: summary });
  });

  it.each([challengeText, summary])("copies the exact text when native sharing is absent (%s)", async (text) => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    await expect(shareOrCopy({ text }, text)).resolves.toEqual({ status: "copied" });
    expect(writeText).toHaveBeenCalledExactlyOnceWith(text);
  });

  it("treats a rejected AbortError as cancellation and leaves the clipboard alone", async () => {
    const share = vi.fn().mockRejectedValue(new DOMException("Dismissed", "AbortError"));
    const writeText = vi.fn();
    vi.stubGlobal("navigator", { share, clipboard: { writeText } });

    await expect(shareOrCopy(challenge, challengeText)).resolves.toEqual({ status: "cancelled" });
    expect(writeText).not.toHaveBeenCalled();
  });

  it("reports native rejection and allows an explicit copy afterwards", async () => {
    const share = vi.fn().mockRejectedValue(new DOMException("Denied", "NotAllowedError"));
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { share, clipboard: { writeText } });

    await expect(shareOrCopy(challenge, challengeText)).resolves.toEqual({ status: "failed", method: "share" });
    expect(writeText).not.toHaveBeenCalled();
    await expect(copyText(challengeText)).resolves.toEqual({ status: "copied" });
    expect(writeText).toHaveBeenCalledExactlyOnceWith(challengeText);
  });

  it("reports an unavailable clipboard when neither API is present", async () => {
    vi.stubGlobal("navigator", {});
    await expect(shareOrCopy(challenge, challengeText)).resolves.toEqual({ status: "unavailable" });
  });

  it("reports a rejected clipboard fallback as a copy failure", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("Clipboard denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    await expect(shareOrCopy({ text: summary }, summary)).resolves.toEqual({ status: "failed", method: "copy" });
  });
});

describe("copyText", () => {
  it("copies the exact invite URL without using native sharing", async () => {
    const share = vi.fn();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { share, clipboard: { writeText } });

    await expect(copyText(invite)).resolves.toEqual({ status: "copied" });
    expect(writeText).toHaveBeenCalledExactlyOnceWith(invite);
    expect(share).not.toHaveBeenCalled();
  });

  it("handles a rejected clipboard write, including an AbortError", async () => {
    const writeText = vi.fn().mockRejectedValue(new DOMException("Copy failed", "AbortError"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    await expect(copyText(invite)).resolves.toEqual({ status: "cancelled" });
  });

  it("handles a missing clipboard", async () => {
    vi.stubGlobal("navigator", {});
    await expect(copyText(invite)).resolves.toEqual({ status: "unavailable" });
  });
});
