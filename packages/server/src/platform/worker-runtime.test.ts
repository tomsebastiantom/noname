import { describe, expect, it, vi } from "vitest";
import { replicaRole, workersEnabled } from "./worker-runtime";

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

describe("replica role", () => {
  it("prefers WORKER_ROLE, which is the explicit statement", () => {
    // SRV-DO-12: both deployments set RUN_WORKERS today; WORKER_ROLE names the role directly and wins.
    expect(replicaRole({ WORKER_ROLE: "api", RUN_WORKERS: "true" } as NodeJS.ProcessEnv)).toBe(
      "api",
    );
    expect(replicaRole({ WORKER_ROLE: "worker" } as NodeJS.ProcessEnv)).toBe("worker");
    expect(replicaRole({ WORKER_ROLE: "all" } as NodeJS.ProcessEnv)).toBe("all");
  });

  it("falls back to RUN_WORKERS, so an existing environment keeps its meaning", () => {
    expect(replicaRole({ RUN_WORKERS: "true" } as NodeJS.ProcessEnv)).toBe("worker");
    expect(replicaRole({} as NodeJS.ProcessEnv)).toBe("api");
  });

  it("refuses an unrecognised role instead of silently becoming an API replica", () => {
    // A typo here would leave a worker replica that never drains a queue.
    expect(() => replicaRole({ WORKER_ROLE: "workers" } as NodeJS.ProcessEnv)).toThrow(
      /WORKER_ROLE must be/,
    );
  });
});
