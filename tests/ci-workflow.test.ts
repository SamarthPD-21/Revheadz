import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(join(process.cwd(), ".github/workflows/checks.yml"), "utf8");
const commands = [...workflow.matchAll(/^\s*(?:- )?run:\s*(.+?)\s*$/gm)].map((match) => match[1]);
const actions = [...workflow.matchAll(/^\s*(?:- )?uses:\s*(.+?)\s*$/gm)].map((match) => match[1]);

describe("checks workflow", () => {
  it("installs, generates the Next types, then runs the four checks in order", () => {
    expect(commands).toEqual([
      "npm ci",
      "npx next typegen",
      "npx tsc --noEmit",
      "npx vitest run",
      "npx eslint .",
      "npx next build",
    ]);
  });

  it("never lets a failing check pass", () => {
    expect(workflow).not.toMatch(/continue-on-error|^\s*(?:- )?if:/m);
  });

  it("runs on pushes to main and on pull requests", () => {
    expect(workflow).toMatch(/^on:\n {2}push:\n {4}branches: \[main\]\n {2}pull_request:$/m);
    expect(workflow).not.toContain("pull_request_target");
  });

  it("has read-only permissions", () => {
    expect(workflow.match(/^\s*permissions:/gm)).toHaveLength(1);
    expect(workflow).toMatch(/^permissions:\n {2}contents: read\n(?=\S|\n)/m);
    expect(workflow).not.toMatch(/:\s*write(?:-all)?\b/);
  });

  it("refers to no secrets", () => {
    expect(workflow).not.toMatch(/secrets|github\.token|GITHUB_TOKEN/i);
  });

  it("pins every action to a major version", () => {
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) expect(action).toMatch(/^actions\/[a-z-]+@v\d+$/);
  });
});
