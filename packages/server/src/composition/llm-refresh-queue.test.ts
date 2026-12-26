import { describe, expect, it, vi } from "vitest";
import {
  LLM_REFRESH_ATTEMPT_MAX_AGE_MS,
  LLM_REFRESH_JOB_NAME,
  type LlmModelRefreshJobInput,
  type LlmRefreshJobSnapshot,
} from "../domains/llm/refresh-attempt";
import {
  enqueueLlmRefreshOn,
  type LlmRefreshEnqueueLock,
  type LlmRefreshQueuePort,
  readLlmRefreshAttemptOn,
} from "./llm-refresh-queue";

const INPUT: LlmModelRefreshJobInput = {
  providerId: "prov-1",
  credentialId: "cred-1",
  scope: "org",
  orgId: "org-1",
  auditOrgId: "org-1",
  actorId: "u-1",
  actorType: "user",
};

function job(overrides: Record<string, unknown> = {}) {
  return {
    data: INPUT,
    returnvalue: undefined,
    failedReason: undefined,
    timestamp: Date.now(),
    processedOn: undefined,
    finishedOn: undefined,
    getState: async () => "waiting",
    remove: vi.fn(async () => undefined),
    ...overrides,
  };
}

function fakeQueue(
  existing: ReturnType<typeof job> | null,
  options: {
    addResult?: (data: Record<string, unknown>) => ReturnType<typeof job> | null;
    removeError?: Error;
  } = {},
) {
  const removed = vi.fn(async () => {
    if (options.removeError) throw options.removeError;
  });
  const existingJob = existing ? { ...existing, remove: removed } : null;
  const added = vi.fn(async (_name: string, data: Record<string, unknown>) => {
    if (options.addResult) return options.addResult(data);
    return job({ data, getState: async () => "waiting" });
  });
  const getJob = vi.fn(async () => existingJob);
  const queue: LlmRefreshQueuePort = {
    getJob,
    add: added,
  };
  return { queue, added, removed, getJob };
}

/** An always-available lock: serializing is exercised by the concurrency tests below. */
function openLock() {
  const acquires: string[] = [];
  let releases = 0;
  const lock: LlmRefreshEnqueueLock = {
    async acquire(providerId) {
      acquires.push(providerId);
      return {
        async release() {
          releases += 1;
        },
      };
    },
  };
  return {
    lock,
    acquires,
    get releases() {
      return releases;
    },
  };
}

/** A real in-memory mutex (FIFO waiters), standing in for the Redis SET NX PX lock. */
function serialLock() {
  let chain = Promise.resolve();
  let releases = 0;
  const acquires: string[] = [];
  const lock: LlmRefreshEnqueueLock = {
    async acquire(providerId) {
      acquires.push(providerId);
      const previous = chain;
      let release!: () => void;
      chain = new Promise<void>((resolve) => {
        release = resolve;
      });
      await previous;
      return {
        async release() {
          releases += 1;
          release();
        },
      };
    },
  };
  return {
    lock,
    acquires,
    get releases() {
      return releases;
    },
  };
}

const JOB_ID = "llm-models-refresh-prov-1";

type RacingJob = Omit<LlmRefreshJobSnapshot, "state" | "data"> & {
  data: LlmModelRefreshJobInput & { attemptId?: string };
  getState(): Promise<string>;
  remove(): Promise<void>;
};

/**
 * Queue double that reproduces the L96 race when two callers overlap: `getJob` has a small
 * read delay and a stale job object's `remove()` deletes whatever currently occupies the job id.
 * With no mutex both concurrent callers read the terminal job, add their own job, and the second
 * stale remove deletes the first fresh job. With the provider mutex the second caller observes the
 * first's fresh job and coalesces.
 */
function racingQueue() {
  const jobs = new Map<string, RacingJob>();
  const added: Array<Record<string, unknown>> = [];
  let removes = 0;
  let getJobCalls = 0;

  function makeJob(
    data: LlmModelRefreshJobInput & { attemptId?: string },
    state: string,
  ): RacingJob {
    return {
      data,
      returnvalue: undefined,
      failedReason: undefined,
      timestamp: Date.now(),
      processedOn: undefined,
      finishedOn: undefined,
      getState: async () => state,
      remove: async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        removes += 1;
        // Stale remove by job id: the old non-atomic implementation could delete a fresh job here.
        jobs.delete(JOB_ID);
      },
    };
  }

  const initial = makeJob({ ...INPUT, attemptId: "stale" }, "failed");
  jobs.set(JOB_ID, initial);

  const queue: LlmRefreshQueuePort = {
    async getJob(jobId) {
      getJobCalls += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return jobs.get(jobId) ?? null;
    },
    async add(_name, data, _options) {
      added.push(data);
      const fresh = makeJob({ ...data }, "waiting");
      jobs.set(JOB_ID, fresh);
      return fresh;
    },
  };
  return {
    queue,
    initial,
    jobs,
    added,
    get removes() {
      return removes;
    },
    get getJobCalls() {
      return getJobCalls;
    },
  };
}

describe("LLM refresh enqueue (D-044)", () => {
  it("coalesces a live waiting/active/delayed job it does not duplicate the provider fetch", async () => {
    for (const state of ["waiting", "active", "delayed", "prioritized", "waiting-children"]) {
      const existing = job({ getState: async () => state });
      const { queue, added, removed } = fakeQueue(existing);
      const result = await enqueueLlmRefreshOn(queue, INPUT, openLock().lock);
      expect(result.enqueued).toBe(false);
      expect(result.attempt).toMatchObject({
        providerId: "prov-1",
        credentialId: "cred-1",
        status: state === "active" ? "running" : "queued",
      });
      expect(added).not.toHaveBeenCalled();
      expect(removed).not.toHaveBeenCalled();
    }
  });

  for (const terminal of ["failed", "completed", "unknown", "stalled"]) {
    it(`replaces a ${terminal} job so an explicit retry runs again`, async () => {
      const existing = job({ getState: async () => terminal });
      const { queue, added, removed } = fakeQueue(existing);
      const result = await enqueueLlmRefreshOn(queue, INPUT, openLock().lock);
      expect(result.enqueued).toBe(true);
      expect(result.attempt.status).toBe("queued");
      expect(removed).toHaveBeenCalledTimes(1);
      expect(added).toHaveBeenCalledTimes(1);
      const [name, data, options] = added.mock.calls[0] as unknown as [
        string,
        LlmModelRefreshJobInput,
        Record<string, unknown>,
      ];
      expect(name).toBe("llm-models-refresh");
      expect(data).toMatchObject({ providerId: "prov-1", credentialId: "cred-1" });
      // Provider-keyed job id, BullMQ retries, and retained state for the GET attempt read.
      expect(options.jobId).toBe("llm-models-refresh-prov-1");
      expect(options.attempts).toBeGreaterThan(1);
      expect(options.removeOnFail).toBe(200);
      expect(options.removeOnComplete).toBe(100);
    });
  }

  it("propagates a remove failure instead of adding under the same id and claiming a fresh attempt", async () => {
    const existing = job({ getState: async () => "failed" });
    const { queue, added, removed } = fakeQueue(existing, {
      removeError: new Error("job could not be removed"),
    });
    const lockState = openLock();
    const { lock } = lockState;
    await expect(enqueueLlmRefreshOn(queue, INPUT, lock)).rejects.toThrow(
      "job could not be removed",
    );
    expect(removed).toHaveBeenCalledTimes(1);
    expect(added).not.toHaveBeenCalled();
    // The critical section release runs even when remove fails.
    expect(lockState.releases).toBe(1);
  });

  it("does not claim fresh when add returns another credential's retained job", async () => {
    const existing = job({ getState: async () => "failed" });
    const raced = job({
      data: { ...INPUT, credentialId: "cred-2", attemptId: "someone-else" },
      getState: async () => "waiting",
    });
    const { queue } = fakeQueue(existing, { addResult: () => raced });
    await expect(enqueueLlmRefreshOn(queue, INPUT, openLock().lock)).rejects.toMatchObject({
      code: "LLM_MODEL_REFRESH_CONFLICT",
    });
  });

  it("does not claim fresh when add returns another attempt for the same credential", async () => {
    const existing = job({ getState: async () => "failed" });
    const raced = job({
      data: { ...INPUT, attemptId: "someone-else" },
      getState: async () => "waiting",
    });
    const { queue } = fakeQueue(existing, { addResult: () => raced });
    const result = await enqueueLlmRefreshOn(queue, INPUT, openLock().lock);
    expect(result.enqueued).toBe(false);
    expect(result.attempt).toMatchObject({ providerId: "prov-1", credentialId: "cred-1" });
  });

  it("replaces an age-expired waiting/active/delayed job so a dead consumer cannot coalesce forever", async () => {
    for (const state of ["waiting", "active", "delayed"]) {
      const existing = job({
        getState: async () => state,
        timestamp: Date.now() - LLM_REFRESH_ATTEMPT_MAX_AGE_MS - 1,
      });
      const { queue, added, removed } = fakeQueue(existing);
      const result = await enqueueLlmRefreshOn(queue, INPUT, openLock().lock);
      expect(result.enqueued, state).toBe(true);
      expect(removed).toHaveBeenCalledTimes(1);
      expect(added).toHaveBeenCalledTimes(1);
    }
  });

  it("does not treat an active/delayed job as stalled when its processedOn is recent", async () => {
    for (const state of ["active", "delayed"]) {
      const existing = job({
        getState: async () => state,
        timestamp: Date.now() - LLM_REFRESH_ATTEMPT_MAX_AGE_MS - 60_000,
        processedOn: Date.now() - 1_000,
      });
      const { queue, added, removed } = fakeQueue(existing);
      const result = await enqueueLlmRefreshOn(queue, INPUT, openLock().lock);
      expect(result.enqueued, state).toBe(false);
      expect(removed).not.toHaveBeenCalled();
      expect(added).not.toHaveBeenCalled();
    }
  });

  it("refuses to coalesce another credential's live job onto that key's attempt", async () => {
    const existing = job({
      data: { ...INPUT, credentialId: "cred-2" },
      getState: async () => "waiting",
    });
    const { queue, added } = fakeQueue(existing);
    await expect(enqueueLlmRefreshOn(queue, INPUT, openLock().lock)).rejects.toMatchObject({
      code: "LLM_MODEL_REFRESH_CONFLICT",
    });
    expect(added).not.toHaveBeenCalled();
  });

  it("enqueues once when no attempt exists", async () => {
    const { queue, added } = fakeQueue(null);
    const result = await enqueueLlmRefreshOn(queue, INPUT, openLock().lock);
    expect(result.enqueued).toBe(true);
    expect(added).toHaveBeenCalledTimes(1);
  });

  it("serializes two concurrent same-credential enqueues: exactly one is accepted and the fresh job survives", async () => {
    const racing = racingQueue();
    const lockState = serialLock();
    const { lock, acquires } = lockState;

    const results = await Promise.all([
      enqueueLlmRefreshOn(racing.queue, INPUT, lock),
      enqueueLlmRefreshOn(racing.queue, INPUT, lock),
    ]);

    // Neither caller may claim a fresh acceptance for the same provider: one 202 attempt is
    // accepted here (enqueued:true), the other coalesces onto it.
    expect(results.filter((result) => result.enqueued)).toHaveLength(1);
    expect(results.find((result) => !result.enqueued)?.attempt).toMatchObject({
      providerId: "prov-1",
      credentialId: "cred-1",
      status: "queued",
    });
    // The serialized second caller saw the first caller's fresh job and neither removed nor
    // replaced it; on the parent (no mutex) both read the stale job and the second stale remove
    // deleted the first fresh job (two adds, two removes).
    expect(racing.removes).toBe(1);
    expect(racing.added).toHaveLength(1);
    const fresh = racing.jobs.get(JOB_ID);
    expect(fresh?.data.attemptId).toBe(racing.added[0]?.attemptId);
    await expect(fresh!.getState()).resolves.toBe("waiting");
    expect(acquires).toEqual(["prov-1", "prov-1"]);
    expect(lockState.releases).toBe(2);
  });

  it("keeps a concurrent other-credential request typed as conflict and preserves the fresh job", async () => {
    const racing = racingQueue();
    const { lock } = serialLock();

    const settled = await Promise.allSettled([
      enqueueLlmRefreshOn(racing.queue, INPUT, lock),
      enqueueLlmRefreshOn(racing.queue, { ...INPUT, credentialId: "cred-2" }, lock),
    ]);
    const values = settled.flatMap((outcome) =>
      outcome.status === "fulfilled" ? [outcome.value] : [],
    );
    const reasons = settled.flatMap((outcome) =>
      outcome.status === "rejected" ? [outcome.reason] : [],
    );

    expect(values).toHaveLength(1);
    expect(values[0]?.enqueued).toBe(true);
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).toMatchObject({ code: "LLM_MODEL_REFRESH_CONFLICT" });
    expect(racing.removes).toBe(1);
    expect(racing.added).toHaveLength(1);
    expect(racing.jobs.get(JOB_ID)?.data.credentialId).toBe("cred-1");
    expect(racing.jobs.get(JOB_ID)?.data.attemptId).toBe(racing.added[0]?.attemptId);
  });

  it("does not let a stale terminal check remove a fresh job that won the lock first", async () => {
    const racing = racingQueue();
    let releasePreparation!: () => void;
    const preparation = new Promise<void>((resolve) => {
      releasePreparation = resolve;
    });
    const lock: LlmRefreshEnqueueLock = {
      async acquire() {
        // Simulate another replica holding the provider lock while it replaces the stale job.
        await preparation;
        return { release: async () => {} };
      },
    };

    const pending = enqueueLlmRefreshOn(racing.queue, INPUT, lock);
    await racing.initial.remove();
    await racing.queue.add(LLM_REFRESH_JOB_NAME, { ...INPUT, attemptId: "fresh" }, {});
    releasePreparation();

    const result = await pending;
    expect(result.enqueued).toBe(false);
    // Only the other replica's remove/add ran; our request never removed the fresh job.
    expect(racing.removes).toBe(1);
    expect(racing.added).toHaveLength(1);
    expect(racing.jobs.get(JOB_ID)?.data.attemptId).toBe("fresh");
    expect(result.attempt).toMatchObject({ providerId: "prov-1", credentialId: "cred-1" });
  });

  it("returns typed retryable unavailable and touches no queue state when the provider lock fails", async () => {
    const unavailableLocks: LlmRefreshEnqueueLock[] = [
      { acquire: async () => null },
      {
        acquire: async () => {
          throw new Error("redis down");
        },
      },
    ];
    for (const lock of unavailableLocks) {
      const existing = job({ getState: async () => "failed" });
      const { queue, added, removed, getJob } = fakeQueue(existing);
      await expect(enqueueLlmRefreshOn(queue, INPUT, lock)).rejects.toMatchObject({
        code: "LLM_MODEL_REFRESH_UNAVAILABLE",
      });
      expect(getJob).not.toHaveBeenCalled();
      expect(added).not.toHaveBeenCalled();
      expect(removed).not.toHaveBeenCalled();
    }
  });
});

describe("LLM refresh attempt read (D-044)", () => {
  it("maps queued/running/succeeded/failed and an unknown/stalled state to truthful attempts", async () => {
    const queueFor = (state: string, extra: Record<string, unknown> = {}) => {
      const existing = job({ getState: async () => state, ...extra });
      return fakeQueue(existing).queue;
    };
    expect(await readLlmRefreshAttemptOn(queueFor("waiting"), "prov-1", "cred-1")).toMatchObject({
      status: "queued",
      retryable: false,
    });
    expect(await readLlmRefreshAttemptOn(queueFor("active"), "prov-1", "cred-1")).toMatchObject({
      status: "running",
      retryable: false,
    });
    expect(
      await readLlmRefreshAttemptOn(
        queueFor("completed", {
          returnvalue: {
            fetched: 458,
            markedUnavailable: 2,
            credentialVerified: true,
            verificationMethod: "authenticated-endpoint",
          },
          finishedOn: 2_000,
        }),
        "prov-1",
        "cred-1",
      ),
    ).toMatchObject({
      status: "succeeded",
      retryable: false,
      fetched: 458,
      markedUnavailable: 2,
      error: null,
    });
    expect(
      await readLlmRefreshAttemptOn(
        queueFor("failed", {
          failedReason: "LLM_PROVIDER_ENDPOINT_FAILED: boom postgres://secret-host/db",
        }),
        "prov-1",
        "cred-1",
      ),
    ).toMatchObject({
      status: "failed",
      retryable: true,
      error: "LLM_PROVIDER_ENDPOINT_FAILED: The provider endpoint could not be reached",
    });
    // Raw failure detail (driver/URL/secret-bearing text) never reaches the org client.
    expect(
      (
        await readLlmRefreshAttemptOn(
          queueFor("failed", {
            failedReason: "LLM_PROVIDER_ENDPOINT_FAILED: boom secret-detail",
          }),
          "prov-1",
          "cred-1",
        )
      )?.error,
    ).not.toContain("secret-detail");
    // An age-expired queued/running job surfaces a retryable failure, never a forever spinner.
    expect(
      await readLlmRefreshAttemptOn(
        queueFor("waiting", {
          timestamp: Date.now() - LLM_REFRESH_ATTEMPT_MAX_AGE_MS - 1,
        }),
        "prov-1",
        "cred-1",
      ),
    ).toMatchObject({
      status: "failed",
      retryable: true,
      error: "The model refresh attempt stalled; retry the refresh",
    });
    // A long queue wait followed by a recent start is NOT stalled: processedOn anchors active/delayed.
    expect(
      await readLlmRefreshAttemptOn(
        queueFor("active", {
          timestamp: Date.now() - LLM_REFRESH_ATTEMPT_MAX_AGE_MS - 60_000,
          processedOn: Date.now() - 1_000,
        }),
        "prov-1",
        "cred-1",
      ),
    ).toMatchObject({ status: "running", retryable: false });
    // A stalled/unknown job must surface retryable failed, never a permanent running spinner.
    expect(await readLlmRefreshAttemptOn(queueFor("stalled"), "prov-1", "cred-1")).toMatchObject({
      status: "failed",
      retryable: true,
    });
    expect(await readLlmRefreshAttemptOn(fakeQueue(null).queue, "prov-1", "cred-1")).toBeNull();
    // Credential A cannot read credential B's retained attempt on the same provider.
    expect(
      await readLlmRefreshAttemptOn(
        queueFor("completed", {
          data: { ...INPUT, credentialId: "cred-2" },
          returnvalue: { fetched: 5, markedUnavailable: 0 },
        }),
        "prov-1",
        "cred-1",
      ),
    ).toBeNull();
  });
});
