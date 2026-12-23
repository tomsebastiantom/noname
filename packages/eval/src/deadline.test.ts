import { describe, expect, it, vi } from "vitest";
import { DeadlineExceededError, withDeadline } from "./deadline";
import { DEFAULT_CHECK_DEADLINE_MS, evaluateChecks } from "./index";
import type { Check } from "./types";

/**
 * EVAL-02: a check that never resolves held the eval worker forever — BullMQ renewed the lock while the event loop lived, so
 * `stalled` never fired and every later run queued behind it. The unit that must fail is the check.
 */
describe("withDeadline", () => {
  it("returns a result that arrives in time", async () => {
    await expect(withDeadline(Promise.resolve("done"), 1000, "fast")).resolves.toBe("done");
  });

  it("rejects with the label once the deadline passes", async () => {
    vi.useFakeTimers();
    const never = new Promise<string>(() => {});
    const pending = withDeadline(never, 50, "check B5.behaviour");
    vi.advanceTimersByTime(60);

    await expect(pending).rejects.toBeInstanceOf(DeadlineExceededError);
    await expect(pending).rejects.toThrow(/check B5\.behaviour exceeded its 50ms deadline/);
    vi.useRealTimers();
  });

  it("does not leave a timer behind for a fast result", async () => {
    vi.useFakeTimers();
    await withDeadline(Promise.resolve(1), 10_000, "fast");
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it("treats a non-positive deadline as no deadline", async () => {
    await expect(withDeadline(Promise.resolve(2), 0, "unbounded")).resolves.toBe(2);
  });
});

describe("a hung check", () => {
  it("becomes unverified instead of holding the run", async () => {
    const hung: Check = {
      meta: {
        id: "hung.check",
        title: "never resolves",
        defaultLevel: "error",
        scope: "home",
      },
      run: () => new Promise(() => {}),
    } as unknown as Check;

    const result = await evaluateChecks([hung], {
      config: { checkDeadlineMs: 30 },
    } as never);

    const check = result.checks.find((entry) => entry.id === "hung.check");
    expect(check?.status).toBe("skip");
    expect(check?.detail).toMatch(/timed out/);
    // A hung check is "we could not verify", so the run is unverified — not failed.
    expect(result.counts.unverified).toBeGreaterThan(0);
    expect(result.counts.fail).toBe(0);
    expect(result.passed).toBe(false);
  }, 10_000);

  it("states a generous default so a slow-but-correct run is not unverified", () => {
    expect(DEFAULT_CHECK_DEADLINE_MS).toBeGreaterThanOrEqual(60_000);
  });
});
