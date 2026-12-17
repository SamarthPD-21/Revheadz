import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import Home from "../app/page";
import { garageList } from "../lib/vehicles/garage";

const html = renderToStaticMarkup(createElement(Home));

describe("home navigation", () => {
  it("links the three gameplay destinations from the hero", () => {
    const nav = html.match(/<nav class="hero-links"[\s\S]*?<\/nav>/)?.[0] ?? "";
    for (const href of ["/cruise", "/playground", "/drag"]) expect(nav).toContain(`href="${href}"`);
  });

  it("derives the collection count from the garage", () => {
    const count = garageList().length;
    expect(html).toContain(`Browse all ${count}`);
  });

  it("keeps the rev action and sends the selected car to its Cruise route", () => {
    expect(html).toContain("Rev it");
    expect(html).toContain("Hear the real thing");
    expect(html).toContain("No installation. No account.");
    const cta = html.match(/<a class="hero-drive" href="([^"]+)"[^>]*>Cruise this car<\/a>/);
    expect(cta?.[1]).toMatch(/^\/cruise\/[a-z0-9_]+$/);
    expect(html).not.toContain(">Drive it<");
  });
});
