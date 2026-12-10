import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * SRV-C-09: tracing fails open, and starting it twice is harmless.
 *
 * A missing or unreachable collector must never keep the server from booting — that is the risk this change introduces by moving
 * instrumentation to a preload, so it is the risk the tests pin. On the parent commit there is no `tracingStarted()` and the SDK is
 * constructed at module load, so the fail-open case cannot even be expressed.
 */
describe("startTracing", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.doUnmock("@opentelemetry/sdk-node");
    vi.resetModules();
  });

  it("fails open when the SDK cannot start", async () => {
    vi.doMock("@opentelemetry/sdk-node", () => ({
      NodeSDK: class {
        start(): void {
          throw new Error("collector unreachable");
        }
        async shutdown(): Promise<void> {
          return undefined;
        }
      },
    }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    const tracing = await import("./tracing");

    expect(() => tracing.startTracing()).not.toThrow();
    expect(tracing.tracingStarted()).toBe(false);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("disabled (failed open)"));
  }, 60_000);

  it("is idempotent, so a preload plus an explicit call starts one SDK", async () => {
    const start = vi.fn();
    vi.doMock("@opentelemetry/sdk-node", () => ({
      NodeSDK: class {
        start = start;
        async shutdown(): Promise<void> {
          return undefined;
        }
      },
    }));
    vi.spyOn(console, "log").mockImplementation(() => undefined);

    const tracing = await import("./tracing");
    tracing.startTracing();
    tracing.startTracing();

    expect(start).toHaveBeenCalledTimes(1);
    expect(tracing.tracingStarted()).toBe(true);
  }, 60_000);
});
