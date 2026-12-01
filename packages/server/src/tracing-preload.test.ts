import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * SRV-C-09: the preload module's only job is to start tracing at import time.
 *
 * Ordering itself is structural (ESM evaluates imports in order, so importing this first installs instrumentation before `@hono/node-server`,
 * `pg`, `ioredis` and the AWS SDK are loaded). What can silently break is the call disappearing from the preload, so that is what is pinned.
 * This lives in its own file because it mocks `./tracing`, and a module mock would leak into the fail-open tests.
 */
describe("tracing preload", () => {
  afterEach(() => {
    vi.doUnmock("./tracing");
    vi.resetModules();
  });

  it("starts tracing when the preload module is evaluated", async () => {
    const startTracing = vi.fn();
    vi.doMock("./tracing", () => ({ startTracing, stopTracing: vi.fn() }));

    await import("./tracing-preload");

    expect(startTracing).toHaveBeenCalledTimes(1);
  });
});
