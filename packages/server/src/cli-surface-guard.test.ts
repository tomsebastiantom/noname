import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * CLI2-03: the CLI was a fourth entry point with no owner, so its prose outlived its code and its commands outlived
 * their purpose — a stale comment about a dependency that no longer existed, and `init` advertising scaffolding it
 * could not do.
 */
describe("CLI surface", () => {
  const root = new URL("../../cli/src/", import.meta.url);

  it("has no comment describing a dependency on a server module", () => {
    const evalCommand = readFileSync(new URL("commands/eval.ts", root), "utf8");
    expect(evalCommand).not.toMatch(/this makes the CLI depend on a server module/i);
  });

  it("does not start infrastructure implicitly", () => {
    const index = readFileSync(new URL("index.ts", root), "utf8");
    // `dev` delegates; only the documented `pnpm rancher` step starts containers.
    expect(index).not.toMatch(/compose", "up", "-d"/);
  });

  it("keeps every command doing something, not printing instructions", () => {
    const index = readFileSync(new URL("index.ts", root), "utf8");
    const actions = [
      ...index.matchAll(/\.action\(async \([^)]*\) => \{([\s\S]*?)\n {2}\}\);/g),
    ].map((match) => match[1]);
    expect(actions.length).toBeGreaterThan(0);
    const printers = actions.filter(
      (body) => !/\bexeca\(|\bfetch\(|\bawait import\(/.test(body) && /\bconsole\.log\(/.test(body),
    );
    expect(printers).toEqual([]);
  });
});
