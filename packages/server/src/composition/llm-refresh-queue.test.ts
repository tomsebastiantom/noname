import { describe, expect, it, vi } from "vitest";
import { llmError } from "../domains/llm/errors";
import {
  LLM_REFRESH_ATTEMPT_MAX_AGE_MS,
  type LlmModelRefreshJobInput,
  type LlmRefreshAuditEvent,
} from "../domains/llm/refresh-attempt";
import {
  enqueueLlmRefreshOn,
  type LlmRefreshQueuePort,
  processLlmRefreshJob,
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
  const queue: LlmRefreshQueuePort = {
    async getJob() {
      return existingJob;
    },
    add: added,
  };
  return { queue, added, removed };
}

describe("LLM refresh enqueue (D-044)", () => {
  it("coalesces a live waiting/active/delayed job it does not duplicate the provider fetch", async () => {
    for (const state of ["waiting", "active", "delayed", "prioritized", "waiting-children"]) {
      const existing = job({ getState: async () => state });
      const { queue, added, removed } = fakeQueue(existing);
      const result = await enqueueLlmRefreshOn(queue, INPUT);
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
      const result = await enqueueLlmRefreshOn(queue, INPUT);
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
    await expect(enqueueLlmRefreshOn(queue, INPUT)).rejects.toThrow("job could not be removed");
    expect(removed).toHaveBeenCalledTimes(1);
    expect(added).not.toHaveBeenCalled();
  });

  it("does not claim fresh when add returns another credential's retained job", async () => {
    const existing = job({ getState: async () => "failed" });
    const raced = job({
      data: { ...INPUT, credentialId: "cred-2", attemptId: "someone-else" },
      getState: async () => "waiting",
    });
    const { queue } = fakeQueue(existing, { addResult: () => raced });
    await expect(enqueueLlmRefreshOn(queue, INPUT)).rejects.toMatchObject({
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
    const result = await enqueueLlmRefreshOn(queue, INPUT);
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
      const result = await enqueueLlmRefreshOn(queue, INPUT);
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
      const result = await enqueueLlmRefreshOn(queue, INPUT);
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
    await expect(enqueueLlmRefreshOn(queue, INPUT)).rejects.toMatchObject({
      code: "LLM_MODEL_REFRESH_CONFLICT",
    });
    expect(added).not.toHaveBeenCalled();
  });

  it("enqueues once when no attempt exists", async () => {
    const { queue, added } = fakeQueue(null);
    const result = await enqueueLlmRefreshOn(queue, INPUT);
    expect(result.enqueued).toBe(true);
    expect(added).toHaveBeenCalledTimes(1);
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

describe("LLM refresh worker body (D-044)", () => {
  const serviceWith = (refreshModels: ReturnType<typeof vi.fn>) => ({ refreshModels }) as never;

  it("runs fetch+apply through the service and audits the completion outcome", async () => {
    const refreshModels = vi.fn(async () => ({
      providerId: "prov-1",
      credentialId: "cred-1",
      models: [],
      fetched: 10,
      markedUnavailable: 1,
      credentialVerified: true,
      verificationMethod: "authenticated-endpoint",
    }));
    const audit = vi.fn(async () => ({}));
    const result = await processLlmRefreshJob(serviceWith(refreshModels), audit, INPUT);
    expect(refreshModels).toHaveBeenCalledWith({
      scope: "org",
      orgId: "org-1",
      credentialId: "cred-1",
    });
    expect(result).toMatchObject({ fetched: 10, markedUnavailable: 1 });
    expect(audit).toHaveBeenCalledTimes(1);
    const event = (audit.mock.calls[0] as unknown as [LlmRefreshAuditEvent])[0];
    expect(event).toMatchObject({
      action: "llm.credential.models_refreshed",
      metadata: expect.objectContaining({
        fetched: 10,
        markedUnavailable: 1,
        credentialVerified: true,
        verificationMethod: "authenticated-endpoint",
      }),
    });
  });

  it("audits a failed attempt and rethrows so BullMQ retries", async () => {
    const refreshModels = vi.fn(async () => {
      throw llmError("LLM_PROVIDER_ENDPOINT_FAILED", "provider boom");
    });
    const audit = vi.fn(async () => ({}));
    let thrown: Error | undefined;
    try {
      await processLlmRefreshJob(serviceWith(refreshModels), audit, INPUT);
    } catch (cause) {
      thrown = cause as Error;
    }
    // The thrown message is what BullMQ stores as failedReason; it MUST carry the typed code.
    expect(thrown?.message).toBe("LLM_PROVIDER_ENDPOINT_FAILED: provider boom");
    const event = (audit.mock.calls[0] as unknown as [LlmRefreshAuditEvent])[0];
    expect(event).toMatchObject({
      action: "llm.credential.models_refresh_failed",
      metadata: expect.objectContaining({
        error: "LLM_PROVIDER_ENDPOINT_FAILED: The provider endpoint could not be reached",
      }),
    });
    // Derive failedReason from the actually thrown error: the curated code branch is reachable.
    const failedQueue = fakeQueue(
      job({
        getState: async () => "failed",
        failedReason: thrown?.message,
      }),
    ).queue;
    expect(await readLlmRefreshAttemptOn(failedQueue, "prov-1", "cred-1")).toMatchObject({
      status: "failed",
      retryable: true,
      error: "LLM_PROVIDER_ENDPOINT_FAILED: The provider endpoint could not be reached",
    });
  });

  it("does not silently skip an audit failure (the attempt fails and is retried)", async () => {
    const refreshModels = vi.fn(async () => ({
      providerId: "prov-1",
      credentialId: "cred-1",
      models: [],
      fetched: 1,
      markedUnavailable: 0,
      credentialVerified: false,
      verificationMethod: "none" as const,
    }));
    const audit = vi.fn(async () => {
      throw new Error("audit down");
    });
    await expect(processLlmRefreshJob(serviceWith(refreshModels), audit, INPUT)).rejects.toThrow(
      "audit down",
    );
  });

  it("audits curated/code text, never raw driver or Vault detail", async () => {
    const refreshModels = vi.fn(async () => {
      throw new Error("password=super-secret db connection detail");
    });
    const audit = vi.fn(async () => ({}));
    await expect(processLlmRefreshJob(serviceWith(refreshModels), audit, INPUT)).rejects.toThrow(
      "password=super-secret db connection detail",
    );
    const event = (audit.mock.calls[0] as unknown as [LlmRefreshAuditEvent])[0];
    expect(event.metadata).toMatchObject({ error: "The model refresh attempt failed" });
    expect(JSON.stringify(event.metadata)).not.toContain("super-secret");
  });
});
