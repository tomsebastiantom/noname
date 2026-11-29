import { describe, expect, it } from "vitest";
import { reuseCachedRun } from "./cache";
import type { EvalResult } from "./types";

function cachedRun(): EvalResult {
  return {
    runId: "original-run",
    checksVersion: "abc",
    passed: true,
    counts: { pass: 2, fail: 0, skip: 0, unverified: 0, flaky: 0, reused: 0 },
    checks: [
      { id: "R1.resolve", status: "pass", level: "error", detail: "ok" },
      { id: "M4.machines", status: "pass", level: "error", detail: "ok" },
    ],
  };
}

describe("reuseCachedRun", () => {
  it("gives the replay a new run id", () => {
    // Keeping the cached id would collide with the original Evidence idempotency key.
    expect(reuseCachedRun(cachedRun(), "new-run").runId).toBe("new-run");
  });

  it("marks the result reused and counts the replayed checks", () => {
    const reused = reuseCachedRun(cachedRun(), "new-run");

    expect(reused.reused).toBe(true);
    expect(reused.counts.reused).toBe(2);
    expect(reused.counts.pass).toBe(2);
    expect(reused.passed).toBe(true);
  });

  it("carries a cache key only when one is given", () => {
    expect(reuseCachedRun(cachedRun(), "r").cacheKey).toBeUndefined();
    expect(reuseCachedRun(cachedRun(), "r", "key-1").cacheKey).toBe("key-1");
  });
});
