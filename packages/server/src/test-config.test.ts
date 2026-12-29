import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The test runner is Bun (bunfig.toml + `bun test`). These assertions keep the
 * memory manifest store, finite timeout, and coverage floor from silently disappearing.
 */
describe("test configuration", () => {
  const packageJson = JSON.parse(
    readFileSync(new URL("../../../package.json", import.meta.url), "utf8"),
  ) as { scripts: Record<string, string> };
  const config = readFileSync(new URL("../../../bunfig.toml", import.meta.url), "utf8");

  it("runs tests through Bun and discovers both test extensions", () => {
    expect(packageJson.scripts.test).toContain("bun ");
    expect(packageJson.scripts.test).toContain("packages");
    expect(packageJson.scripts.test).not.toContain("scripts");
    expect(packageJson.scripts["test:scripts"]).toContain("scripts");
    // Bun discovers .test.ts, .test.tsx and .test.mts without an explicit include list.
  });

  it("loads Vitest globals and the memory manifest preload", () => {
    expect(config).toContain('globals = "vitest"');
    expect(config).toContain('preload = ["./scripts/bun-test-preload.ts"]');
    const preload = readFileSync(
      new URL("../../../scripts/bun-test-preload.ts", import.meta.url),
      "utf8",
    );
    expect(preload).toContain('process.env.MANIFEST_STORE = "memory"');
  });

  it("ignores build output and excludes tests from coverage", () => {
    expect(config).toContain('"**/dist/**"');
    expect(config).toContain("coverageSkipTestFiles = true");
    expect(config).toContain('"packages/server/src/drizzle.ts"');
  });

  it("enforces a coverage floor instead of only reporting it", () => {
    // Bun 1.5 enforces the line and function floors; it accepts but does not enforce
    // statement/branch thresholds, so only the enforceable metrics are asserted here.
    const thresholds = /coverageThreshold\s*=\s*\{([\s\S]*?)\}/.exec(config);
    expect(thresholds).not.toBeNull();

    const floors = [...(thresholds?.[1] ?? "").matchAll(/(\w+)\s*=\s*([\d.]+)/g)].map((match) => [
      match[1],
      Number(match[2]),
    ]);
    expect(floors.map(([key]) => key).sort()).toEqual(["functions", "lines"]);
    for (const [, floor] of floors) expect(floor).toBeGreaterThan(0);
  });

  it("keeps a finite test timeout", () => {
    const timeout = /--timeout=(\d+)/.exec(packageJson.scripts.test);
    expect(timeout).not.toBeNull();
    expect(Number(timeout?.[1] ?? "0")).toBeGreaterThan(0);
  });
});
