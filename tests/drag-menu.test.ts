import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const component = readFileSync("components/drag/DragApp.tsx", "utf8");
const css = readFileSync("app/globals.css", "utf8");
const classBoard = readFileSync("components/drag/ClassBoard.tsx", "utf8");

describe("drag entry menu", () => {
  it("uses a scoped one-column action grid with equal full-width rows", () => {
    expect(css).toContain(".drag-lobby .menu-actions { display: grid; grid-template-columns: minmax(0, 1fr);");
    expect(css).toContain(".drag-lobby .menu-option {");
    expect(css).toContain("width: 100%;");
    expect(css).toContain("padding: 16px;");
  });

  it("makes CPU primary and keeps the room field aligned with Join", () => {
    expect(css).toContain(".drag-lobby .menu-option-primary { background: #ff801f;");
    expect(css).toContain(".drag-lobby .menu-join-row { display: grid; grid-template-columns: minmax(0, 1fr) 6.5rem;");
    expect(component).toContain('className="menu-option menu-option-primary"');
  });

  it("has a reserved status line, retry, keyboard submit and destination heading focus", () => {
    expect(css).toContain(".drag-status {");
    expect(css).toContain("min-height: 24px;");
    expect(component).toContain("Retry");
    expect(component).toContain('onSubmit={(e)');
    expect(component).toContain("previousPhase.current !== phase");
    expect(classBoard).toContain("tabIndex={-1}");
  });
});
