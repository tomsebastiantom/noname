import { describe, expect, it, vi } from "vitest";
import { workersEnabled } from "./worker-runtime";

/**
 * `SRV-C-10`: the worker gate defaults **off**, and the scheduler obeys it.
 *
 * Defaulting to `true` meant an API replica that forgot `RUN_WORKERS=false` took on job processing as well as HTTP, and — because
 * `schedules.start()` ran unconditionally — both the API and the worker deployments ran every nightly sweep, doubling each cadence. The
 * worker deployment sets `RUN_WORKERS=true` explicitly; the API does not; `pnpm dev:stack` opts its single process in.
 */
describe("worker gate", () => {
  it("is off when RUN_WORKERS is absent", () => {
    vi.stubEnv("RUN_WORKERS", undefined as unknown as string);

    expect(workersEnabled()).toBe(false);
  });

  it("is on only for an explicit true/1", () => {
    vi.stubEnv("RUN_WORKERS", "true");
    expect(workersEnabled()).toBe(true);

    vi.stubEnv("RUN_WORKERS", "1");
    expect(workersEnabled()).toBe(true);

    vi.stubEnv("RUN_WORKERS", "false");
    expect(workersEnabled()).toBe(false);

    vi.stubEnv("RUN_WORKERS", "yes");
    expect(workersEnabled()).toBe(false);

    vi.unstubAllEnvs();
  });
});
