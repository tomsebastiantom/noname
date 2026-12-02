import { afterEach, describe, expect, it } from "vitest";
import { replicaRole, workersEnabled } from "./worker-runtime";

/**
 * `SRV-DO-12`: the role is named and read once. These pin both halves — the derivation, and the fact that `workersEnabled()` did not change meaning for any
 * environment that exists today.
 */
describe("replica role", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it("derives from RUN_WORKERS when WORKER_ROLE is not declared, as both deployments set it", () => {
    expect(replicaRole({ RUN_WORKERS: "true" })).toBe("worker");
    expect(replicaRole({ RUN_WORKERS: "1" })).toBe("worker");
    expect(replicaRole({ RUN_WORKERS: "false" })).toBe("api");
    expect(replicaRole({})).toBe("api");
  });

  it("lets WORKER_ROLE win, including all", () => {
    expect(replicaRole({ WORKER_ROLE: "api", RUN_WORKERS: "true" })).toBe("api");
    expect(replicaRole({ WORKER_ROLE: "worker" })).toBe("worker");
    expect(replicaRole({ WORKER_ROLE: "ALL" })).toBe("all");
  });

  it("throws on a typo instead of silently becoming an API replica that never drains a queue", () => {
    expect(() => replicaRole({ WORKER_ROLE: "workerz" })).toThrow(
      /WORKER_ROLE must be api, worker or all/,
    );
  });

  it("keeps workersEnabled's meaning: off by default, on for worker and all", () => {
    process.env = { ...saved };
    delete process.env.WORKER_ROLE;
    delete process.env.RUN_WORKERS;
    expect(workersEnabled()).toBe(false);

    process.env.RUN_WORKERS = "true";
    expect(workersEnabled()).toBe(true);

    process.env.WORKER_ROLE = "all";
    process.env.RUN_WORKERS = "false";
    expect(workersEnabled()).toBe(true);

    process.env.WORKER_ROLE = "api";
    process.env.RUN_WORKERS = "true";
    expect(workersEnabled()).toBe(false);
  });
});
