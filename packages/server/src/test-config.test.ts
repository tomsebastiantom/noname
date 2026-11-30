import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * CLI-07: CI ran `pnpm verify`, but the runner only included `*.test.ts`, so a `*.test.tsx` would never run — and
 * coverage measured one package, so the figure a reviewer saw described the server, not the product.
 */
describe("test configuration", () => {
  const config = readFileSync(new URL("../../../vitest.config.ts", import.meta.url), "utf8");

  it("runs both test extensions", () => {
    expect(config).toContain('"./packages/**/*.test.ts"');
    expect(config).toContain('"./packages/**/*.test.tsx"');
  });

  it("measures every package, not only the server", () => {
    const coverageBlock = config.slice(config.indexOf("coverage: {"));
    expect(coverageBlock).toContain('"./packages/*/src/**/*.ts"');
    expect(coverageBlock).toContain('"./packages/*/src/**/*.tsx"');
    // Tests are not the product.
    expect(coverageBlock).toContain('"./packages/*/src/**/*.test.ts"');
  });

  it("enforces a coverage floor instead of only reporting it", () => {
    const coverageBlock = config.slice(config.indexOf("coverage: {"));
    const thresholds = /thresholds:\s*\{([\s\S]*?)\}/.exec(coverageBlock);
    expect(thresholds).not.toBeNull();

    const floors = [...(thresholds?.[1] ?? "").matchAll(/(\w+):\s*(\d+)/g)].map((match) => [
      match[1],
      Number(match[2]),
    ]);
    // All four dimensions, and none of them zero (a zero floor is a report, not a gate).
    expect(floors.map(([key]) => key).sort()).toEqual([
      "branches",
      "functions",
      "lines",
      "statements",
    ]);
    for (const [, floor] of floors) expect(floor).toBeGreaterThan(0);
  });

  it("keeps a finite test timeout", () => {
    // A "no timeout" would hide a hang; the allowance exists for parallel load, not to remove the ceiling.
    const timeout = /testTimeout:\s*([\d_]+)/.exec(config);
    expect(timeout).not.toBeNull();
    expect(Number((timeout?.[1] ?? "0").replaceAll("_", ""))).toBeGreaterThan(0);
  });
});
