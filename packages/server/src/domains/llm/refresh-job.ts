import { isLlmError, llmError } from "./errors";
import {
  curatedRefreshError,
  type LlmModelRefreshJobInput,
  type LlmModelRefreshJobResult,
  type LlmRefreshAuditSink,
} from "./refresh-attempt";
import type { LlmService } from "./service";

/**
 * Raw-detail log sink for the model-refresh worker. Composition wires the platform logger in;
 * the domain never imports `platform/logger`, so the worker body stays a leaf-domain module.
 */
export type LlmRefreshLogSink = (level: "error", message: string, cause: unknown) => void;

function errorText(cause: unknown): string {
  if (isLlmError(cause)) return `${cause.llmCode}: ${cause.message}`;
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * The worker body: fetch + atomic apply via the service, then audit the real outcome.
 *
 * - Audit metadata carries ONLY the curated/code error text (org audit is readable): raw
 *   driver/Vault/DB detail is logged server-side through the injected sink and kept in the
 *   job/log detail.
 * - The thrown error is code-prefixed (`CODE: message`) so BullMQ's `failedReason` and the attempt
 *   read's curated mapping can recover the typed code; throwing the bare LlmError message made
 *   every real failure map to the generic "failed".
 * - A failed fetch/apply is rethrown so BullMQ's retry policy owns the retry; an audit failure
 *   also fails the attempt (apply is idempotent, so the retry converges and audit is never skipped).
 */
export async function processLlmRefreshJob(
  service: Pick<LlmService, "refreshModels">,
  audit: LlmRefreshAuditSink,
  input: LlmModelRefreshJobInput,
  log: LlmRefreshLogSink,
): Promise<LlmModelRefreshJobResult> {
  let result: Awaited<ReturnType<LlmService["refreshModels"]>>;
  try {
    result = await service.refreshModels({
      scope: input.scope,
      orgId: input.orgId,
      credentialId: input.credentialId,
    });
  } catch (cause) {
    const raw = errorText(cause);
    log(
      "error",
      `[llm.refresh] attempt failed provider=${input.providerId} credential=${input.credentialId}`,
      cause,
    );
    await audit({
      orgId: input.auditOrgId,
      action:
        input.scope === "platform"
          ? "platform.llm.credential.models_refresh_failed"
          : "llm.credential.models_refresh_failed",
      actorType: input.actorType,
      actorId: input.actorId ?? "system",
      subjectType: "llm.credential",
      subjectId: input.credentialId,
      metadata: {
        credentialId: input.credentialId,
        providerId: input.providerId,
        error: curatedRefreshError(raw),
      },
    });
    // The typed code prefix is what survives into BullMQ's failedReason; raw detail stays in the
    // job/log, never on the org wire attempt.
    const code = isLlmError(cause) ? cause.llmCode : "LLM_MODEL_REFRESH_UNAVAILABLE";
    throw llmError(code, raw.startsWith(`${code}:`) ? raw : `${code}: ${raw}`);
  }
  await audit({
    orgId: input.auditOrgId,
    action:
      input.scope === "platform"
        ? "platform.llm.credential.models_refreshed"
        : "llm.credential.models_refreshed",
    actorType: input.actorType,
    actorId: input.actorId ?? "system",
    subjectType: "llm.credential",
    subjectId: input.credentialId,
    metadata: {
      credentialId: input.credentialId,
      providerId: result.providerId,
      fetched: result.fetched,
      markedUnavailable: result.markedUnavailable,
      credentialVerified: result.credentialVerified,
      verificationMethod: result.verificationMethod,
    },
  });
  return {
    providerId: result.providerId,
    credentialId: result.credentialId,
    fetched: result.fetched,
    markedUnavailable: result.markedUnavailable,
    credentialVerified: result.credentialVerified,
    verificationMethod: result.verificationMethod,
  };
}
