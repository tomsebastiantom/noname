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

  it("keeps a finite test timeout", () => {
    // A "no timeout" would hide a hang; the allowance exists for parallel load, not to remove the ceiling.
    const timeout = /testTimeout:\s*([\d_]+)/.exec(config);
    expect(timeout).not.toBeNull();
    expect(Number((timeout?.[1] ?? "0").replaceAll("_", ""))).toBeGreaterThan(0);
  });
});
