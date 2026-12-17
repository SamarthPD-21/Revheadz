export type ShareResult =
  | { status: "shared" | "copied" | "cancelled" | "unavailable" }
  | { status: "failed"; method: "share" | "copy" };

export async function copyText(text: string): Promise<ShareResult> {
  try {
    if (typeof navigator === "undefined" || typeof navigator.clipboard?.writeText !== "function") {
      return { status: "unavailable" };
    }
    await navigator.clipboard.writeText(text);
    return { status: "copied" };
  } catch (error) {
    if (typeof error === "object" && error !== null && "name" in error && error.name === "AbortError") {
      return { status: "cancelled" };
    }
    return { status: "failed", method: "copy" };
  }
}

export async function shareOrCopy(data: ShareData, clipboardText: string): Promise<ShareResult> {
  try {
    if (typeof navigator === "undefined" || typeof navigator.share !== "function") {
      return copyText(clipboardText);
    }
    await navigator.share(data);
    return { status: "shared" };
  } catch (error) {
    if (typeof error === "object" && error !== null && "name" in error && error.name === "AbortError") {
      return { status: "cancelled" };
    }
    return { status: "failed", method: "share" };
  }
}
