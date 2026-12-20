import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Home from "../app/page";

const html = renderToStaticMarkup(createElement(Home));
const modes = html.match(/<section[^>]*aria-label="Modes"[\s\S]*?<\/section>/)?.[0] ?? "";

const cards = [
  { href: "/cruise", title: "Cruise", image: "cruise.webp" },
  { href: "/playground", title: "Playground", image: "playground.webp" },
  { href: "/drag", title: "Drag racing", image: "drag.webp" },
];

describe("home gameplay cards", () => {
  it.each(cards)("links $title with a poster and a readable heading", ({ href, title, image }) => {
    const card = modes.match(new RegExp(`<a[^>]*href="${href}"[^>]*>[\\s\\S]*?<\\/a>`))?.[0] ?? "";
    expect(card).toContain('class="mode-shot"');
    expect(card).toContain(`src="/home/${image}"`);
    expect(card).toContain(`>${title}</h2>`);
    expect(card).toMatch(/<p>[^<]+<\/p>/);
    expect(card).toContain('alt=""');
  });

  it.each(cards)("ships an optimized WebP for $title", ({ image }) => {
    const bytes = readFileSync(new URL(`../public/home/${image}`, import.meta.url));
    expect(bytes.toString("ascii", 0, 4)).toBe("RIFF");
    expect(bytes.toString("ascii", 8, 12)).toBe("WEBP");
    expect(bytes.length).toBeGreaterThan(1024);
    expect(bytes.length).toBeLessThan(300_000);
  });

  it("does not attach video sources or preload playback on the initial render", () => {
    const video = modes.match(/<video[^>]*>[\s\S]*?<\/video>/)?.[0] ?? "";
    expect(video).toContain('preload="none"');
    expect(video).toContain('playsInline=""');
    expect(video).not.toMatch(/\b(?:autoplay|src|poster)=/i);
    expect(video).not.toContain("<source");
    expect(html).not.toMatch(/\/home\/cruise\.(webm|mp4)/);
  });
});
