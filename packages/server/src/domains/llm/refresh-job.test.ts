import { describe, expect, it, vi } from "vitest";
import { llmError } from "./errors";
import type { LlmModelRefreshJobInput, LlmRefreshAuditEvent } from "./refresh-attempt";
import { type LlmRefreshLogSink, processLlmRefreshJob } from "./refresh-job";

const INPUT: LlmModelRefreshJobInput = {
  providerId: "prov-1",
  credentialId: "cred-1",
  scope: "org",
  orgId: "org-1",
  auditOrgId: "org-1",
  actorId: "u-1",
  actorType: "user",
};

describe("LLM refresh worker body (D-044, domain seam)", () => {
  const serviceWith = (refreshModels: ReturnType<typeof vi.fn>) => ({ refreshModels }) as never;
  const quietLog: LlmRefreshLogSink = () => {};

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
    const log = vi.fn(quietLog);
    const result = await processLlmRefreshJob(serviceWith(refreshModels), audit, INPUT, log);
    expect(refreshModels).toHaveBeenCalledWith({
      scope: "org",
      orgId: "org-1",
      credentialId: "cred-1",
    });
    expect(result).toMatchObject({ fetched: 10, markedUnavailable: 1 });
    expect(log).not.toHaveBeenCalled();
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

  it("audits a failed attempt, logs raw detail through the injected sink, and rethrows code-prefixed", async () => {
    const refreshModels = vi.fn(async () => {
      throw llmError("LLM_PROVIDER_ENDPOINT_FAILED", "provider boom");
    });
    const audit = vi.fn(async () => ({}));
    const log = vi.fn(quietLog);
    let thrown: Error | undefined;
    try {
      await processLlmRefreshJob(serviceWith(refreshModels), audit, INPUT, log);
    } catch (cause) {
      thrown = cause as Error;
    }
    // The thrown message is what BullMQ stores as failedReason; it MUST carry the typed code.
    expect(thrown?.message).toBe("LLM_PROVIDER_ENDPOINT_FAILED: provider boom");
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]?.slice(0, 2)).toEqual([
      "error",
      "[llm.refresh] attempt failed provider=prov-1 credential=cred-1",
    ]);
    const event = (audit.mock.calls[0] as unknown as [LlmRefreshAuditEvent])[0];
    expect(event).toMatchObject({
      action: "llm.credential.models_refresh_failed",
      metadata: expect.objectContaining({
        error: "LLM_PROVIDER_ENDPOINT_FAILED: The provider endpoint could not be reached",
      }),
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
    await expect(
      processLlmRefreshJob(serviceWith(refreshModels), audit, INPUT, quietLog),
    ).rejects.toThrow("audit down");
  });

  it("audits curated/code text while the raw cause goes only to the log sink", async () => {
    const refreshModels = vi.fn(async () => {
      throw new Error("password=super-secret db connection detail");
    });
    const audit = vi.fn(async () => ({}));
    const log = vi.fn(quietLog);
    await expect(
      processLlmRefreshJob(serviceWith(refreshModels), audit, INPUT, log),
    ).rejects.toThrow("password=super-secret db connection detail");
    const event = (audit.mock.calls[0] as unknown as [LlmRefreshAuditEvent])[0];
    expect(event.metadata).toMatchObject({ error: "The model refresh attempt failed" });
    expect(JSON.stringify(event.metadata)).not.toContain("super-secret");
    // Raw driver/Vault detail is logged server-side through the injected sink.
    const loggedCause = log.mock.calls[0]?.[2];
    expect(loggedCause).toBeInstanceOf(Error);
    expect((loggedCause as Error).message).toContain("super-secret");
  });
});
