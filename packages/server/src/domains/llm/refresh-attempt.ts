import type {
  LlmModelDto,
  LlmModelRefreshAttempt,
  LlmModelRefreshStatus,
  LlmProviderKind,
  LlmVerificationMethod,
} from "@noname/contracts";
import { isLlmError } from "./errors";
import type { LlmService } from "./service";

/**
 * Durable model-refresh attempt value (D-044). The job is keyed by provider so a double click
 * coalesces; the attempt is read back from the same retained BullMQ job (`queued`/`running`/
 * `succeeded`/`failed`) and carries counts + error, never a secret.
 */
export interface LlmModelRefreshJobInput {
  providerId: string;
  credentialId: string;
  scope: "platform" | "org";
  orgId: string | null;
  /** Org whose audit chain records the worker's outcome (platform org for platform requests). */
  auditOrgId: string;
  actorId: string | null;
  actorType: "user" | "service";
}

export interface LlmModelRefreshJobResult {
  providerId: string;
  credentialId: string;
  fetched: number;
  markedUnavailable: number;
  credentialVerified: boolean;
  verificationMethod: LlmVerificationMethod;
  providerKind: LlmProviderKind;
}

/** Result of the worker's fetch+apply body (models included for service callers/tests). */
export interface LlmModelRefreshApplyResult extends LlmModelRefreshJobResult {
  models: LlmModelDto[];
}

/**
 * Narrow queue port the service depends on (the adapter is composed in the kernel/composition
 * root, like provisioning). `enqueue` is coalescing-by-provider; `read` maps the retained job.
 */
export interface LlmModelRefreshQueuePort {
  enqueue(
    input: LlmModelRefreshJobInput,
  ): Promise<{ enqueued: boolean; attempt: LlmModelRefreshAttempt }>;
  read(providerId: string): Promise<LlmModelRefreshAttempt | null>;
}

export const LLM_REFRESH_JOB_NAME = "llm-models-refresh";

/** BullMQ 5 refuses ":" in a custom job id, so the provider uuid is joined with a hyphen. */
export function llmRefreshJobId(providerId: string): string {
  return `llm-models-refresh-${providerId}`;
}

export interface LlmRefreshJobSnapshot {
  state: string;
  data?: Partial<LlmModelRefreshJobInput>;
  returnvalue?: unknown;
  failedReason?: string;
  timestamp?: number;
  processedOn?: number;
  finishedOn?: number;
}

function isoOf(value: number | undefined | null): string | null {
  return typeof value === "number" && Number.isFinite(value) ? new Date(value).toISOString() : null;
}

function countsOf(returnvalue: unknown): {
  fetched: number | null;
  markedUnavailable: number | null;
  error: string | null;
} {
  if (typeof returnvalue !== "object" || returnvalue === null) {
    return { fetched: null, markedUnavailable: null, error: null };
  }
  const record = returnvalue as Record<string, unknown>;
  return {
    fetched: typeof record.fetched === "number" ? record.fetched : null,
    markedUnavailable:
      typeof record.markedUnavailable === "number" ? record.markedUnavailable : null,
    error: typeof record.error === "string" ? record.error : null,
  };
}

/**
 * Map a BullMQ job snapshot to the wire attempt. Terminal states are honest; an unknown/stalled
 * state is a retryable failure (never a forever "running" state the client would spin on).
 */
export function attemptFromJobSnapshot(
  providerId: string,
  job: LlmRefreshJobSnapshot,
): LlmModelRefreshAttempt {
  const queuedStates = new Set(["waiting", "delayed", "prioritized", "waiting-children", "paused"]);
  const credentialId = typeof job.data?.credentialId === "string" ? job.data.credentialId : null;
  const acceptedAt = isoOf(job.timestamp);
  const activity = job.finishedOn ?? job.processedOn ?? job.timestamp;
  if (job.state === "active") {
    return base(
      providerId,
      credentialId,
      "running",
      false,
      null,
      null,
      null,
      acceptedAt,
      isoOf(activity),
    );
  }
  if (queuedStates.has(job.state)) {
    return base(
      providerId,
      credentialId,
      "queued",
      false,
      null,
      null,
      null,
      acceptedAt,
      isoOf(activity),
    );
  }
  if (job.state === "completed") {
    const counts = countsOf(job.returnvalue);
    return base(
      providerId,
      credentialId,
      "succeeded",
      false,
      counts.fetched,
      counts.markedUnavailable,
      counts.error,
      acceptedAt,
      isoOf(activity),
    );
  }
  if (job.state === "failed") {
    const counts = countsOf(job.returnvalue);
    return base(
      providerId,
      credentialId,
      "failed",
      true,
      counts.fetched,
      counts.markedUnavailable,
      job.failedReason?.trim() || "The model refresh attempt failed",
      acceptedAt,
      isoOf(activity),
    );
  }
  // Unknown/stalled/absent state: surface a retryable failure instead of a permanent spinner.
  return base(
    providerId,
    credentialId,
    "failed",
    true,
    null,
    null,
    "The model refresh attempt state is unknown; retry the refresh",
    acceptedAt,
    isoOf(activity),
  );
}

function base(
  providerId: string,
  credentialId: string | null,
  status: LlmModelRefreshStatus,
  retryable: boolean,
  fetched: number | null,
  markedUnavailable: number | null,
  error: string | null,
  acceptedAt: string | null,
  updatedAt: string | null,
): LlmModelRefreshAttempt {
  return {
    providerId,
    credentialId,
    status,
    retryable,
    fetched,
    markedUnavailable,
    error,
    acceptedAt,
    updatedAt,
  };
}

/** The attempt returned immediately by an accepted POST (before a worker has picked it up). */
export function acceptedAttempt(
  input: LlmModelRefreshJobInput,
  acceptedAt: string,
): LlmModelRefreshAttempt {
  return base(
    input.providerId,
    input.credentialId,
    "queued",
    false,
    null,
    null,
    null,
    acceptedAt,
    acceptedAt,
  );
}

export interface LlmRefreshAuditEvent {
  orgId: string;
  action: string;
  actorType: "user" | "service";
  actorId: string;
  subjectType: "llm.credential";
  subjectId: string;
  metadata: Record<string, unknown>;
}

export type LlmRefreshAuditSink = (event: LlmRefreshAuditEvent) => Promise<unknown>;

function errorText(cause: unknown): string {
  if (isLlmError(cause)) return `${cause.llmCode}: ${cause.message}`;
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * The worker body: fetch + atomic apply via the service, then audit the real outcome.
 *
 * A failed fetch/apply is audited as the failed attempt and rethrown so BullMQ's retry policy owns
 * the retry; an audit failure also fails the attempt (the apply is idempotent, so the retry
 * converges and the audit is never silently skipped).
 */
export async function processLlmRefreshJob(
  service: Pick<LlmService, "refreshModels">,
  audit: LlmRefreshAuditSink | undefined,
  input: LlmModelRefreshJobInput,
): Promise<LlmModelRefreshJobResult> {
  let result: Awaited<ReturnType<LlmService["refreshModels"]>>;
  try {
    result = await service.refreshModels({
      scope: input.scope,
      orgId: input.orgId,
      credentialId: input.credentialId,
    });
  } catch (cause) {
    if (audit) {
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
          error: errorText(cause),
        },
      });
    }
    throw cause;
  }
  if (audit) {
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
  }
  return {
    providerId: result.providerId,
    credentialId: result.credentialId,
    fetched: result.fetched,
    markedUnavailable: result.markedUnavailable,
    credentialVerified: result.credentialVerified,
    verificationMethod: result.verificationMethod,
    providerKind: result.providerKind,
  };
}
