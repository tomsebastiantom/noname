import { describe, expect, it, vi } from "vitest";
import { llmError } from "../domains/llm/errors";
import { type LlmModelRefreshJobInput, processLlmRefreshJob } from "../domains/llm/refresh-attempt";
import {
  enqueueLlmRefreshOn,
  type LlmRefreshAuditEvent,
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
    timestamp: 1_000,
    processedOn: undefined,
    finishedOn: undefined,
    getState: async () => "waiting",
    remove: vi.fn(async () => undefined),
    ...overrides,
  };
}

function fakeQueue(existing: ReturnType<typeof job> | null) {
  const added = vi.fn(async () => undefined);
  const removed = existing?.remove ?? vi.fn(async () => undefined);
  const queue: LlmRefreshQueuePort = {
    async getJob() {
      return existing;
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

  for (const terminal of ["failed", "completed"]) {
    it(`replaces a terminal ${terminal} job so an explicit retry runs again`, async () => {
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
    expect(await readLlmRefreshAttemptOn(queueFor("waiting"), "prov-1")).toMatchObject({
      status: "queued",
      retryable: false,
    });
    expect(await readLlmRefreshAttemptOn(queueFor("active"), "prov-1")).toMatchObject({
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
        queueFor("failed", { failedReason: "LLM_PROVIDER_ENDPOINT_FAILED: boom" }),
        "prov-1",
      ),
    ).toMatchObject({
      status: "failed",
      retryable: true,
      error: "LLM_PROVIDER_ENDPOINT_FAILED: boom",
    });
    // A stalled/unknown job must surface retryable failed, never a permanent running spinner.
    expect(await readLlmRefreshAttemptOn(queueFor("stalled"), "prov-1")).toMatchObject({
      status: "failed",
      retryable: true,
    });
    expect(await readLlmRefreshAttemptOn(fakeQueue(null).queue, "prov-1")).toBeNull();
  });
});

describe("LLM refresh worker body (D-044)", () => {
  const serviceWith = (refreshModels: ReturnType<typeof vi.fn>) => ({ refreshModels }) as never;

  it("runs fetch+apply through the service and audits the completion outcome", async () => {
    const refreshModels = vi.fn(async () => ({
      providerId: "prov-1",
      credentialId: "cred-1",
      providerKind: "openai_compatible",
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
    await expect(
      processLlmRefreshJob(serviceWith(refreshModels), audit, INPUT),
    ).rejects.toMatchObject({ code: "LLM_PROVIDER_ENDPOINT_FAILED" });
    const event = (audit.mock.calls[0] as unknown as [LlmRefreshAuditEvent])[0];
    expect(event).toMatchObject({
      action: "llm.credential.models_refresh_failed",
      metadata: expect.objectContaining({
        error: "LLM_PROVIDER_ENDPOINT_FAILED: provider boom",
      }),
    });
  });

  it("does not silently skip an audit failure (the attempt fails and is retried)", async () => {
    const refreshModels = vi.fn(async () => ({
      providerId: "prov-1",
      credentialId: "cred-1",
      providerKind: "openai_compatible" as const,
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
});
