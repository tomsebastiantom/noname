import type { LlmErrorCode } from "@noname/contracts";
import { DomainError } from "../../../kernel/errors/domain-error";
import { isLlmError, type LlmError, llmError } from "../errors";
import {
  type ModelAttemptContext,
  type ModelAttemptOutcome,
  type ModelCallErrorInfo,
  type ModelCallInput,
  type ModelCredentialResolver,
  type ModelFallbackReference,
  type ModelGateway,
  ModelGatewayError,
  type ModelOutput,
  type ModelReference,
  type ModelTransport,
  ModelTransportError,
  type ResolvedModelCredential,
  type TokenUsage,
  type TransportInput,
} from "./types";
import { normalizeProviderUsage, sumUsage } from "./usage";

/**
 * Model gateway (moved from `agent/native/gateway.ts`; structured model references in plan v3).
 *
 * One owner of the provider retry policy, credential/model resolution, usage normalisation and
 * attempt accounting. The transport is a single-step provider adapter; this module never executes
 * tools or loops over model calls itself.
 *
 * Resolution is a port (`ModelCredentialResolver`): it receives a structured model reference and an
 * optional explicit BYOK credential id, and returns ordered credential candidates — each carrying
 * the provider row's `kind`/`base_url` and the funding source — or a typed `LlmError`. There is no
 * env fallback and no mock: a resolution failure is thrown as the typed error, never replaced.
 *
 * Retry policy is ours, not provider default: retry only 408/425/429/5xx/network (and a per-attempt
 * timeout), never 400/401/403/404/409/quota/caller abort; honour Retry-After when it is < 60 s;
 * capped exponential backoff with jitter; an explicit attempt cap per credential; a total deadline
 * distinct from each attempt timeout. Every provider attempt is reported to the caller's attempt
 * lifecycle, including failed/discarded ones, so budget and trace see the real calls.
 *
 * Fallback order: an explicit BYOK credential choice is used alone (no fallback); otherwise the
 * ordered candidates for the primary model are tried in turn (a failed/disabled key is skipped only
 * when another configured candidate exists), and a configured fallback model is tried only after the
 * primary model's candidates exhaust retryable attempts.
 */

export const RETRYABLE_STATUSES = new Set([
  408,
  425,
  429,
  ...Array.from({ length: 100 }, (_value, index) => 500 + index),
]);

export interface RetryPolicy {
  maxAttempts: number;
  baseDelayMs: number;
  factor: number;
  maxDelayMs: number;
  jitterRatio: number;
  /** Retry-After above this is not waited for; the attempt is not retried (default 60 s). */
  retryAfterMaxMs: number;
  attemptTimeoutMs: number;
  totalDeadlineMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 500,
  factor: 2,
  maxDelayMs: 128_000,
  jitterRatio: 0.2,
  retryAfterMaxMs: 60_000,
  attemptTimeoutMs: 60_000,
  totalDeadlineMs: 300_000,
};

export interface ModelGatewayConfig {
  transport: ModelTransport;
  resolveCredentials: ModelCredentialResolver;
  retry?: Partial<RetryPolicy>;
  /** Injectable for deterministic backoff/jitter tests. */
  random?: () => number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Resolution failures that may move on to a configured fallback model (never a policy/allowlist error). */
const FALLBACK_ELIGIBLE_CODES = new Set<LlmErrorCode>([
  "LLM_NO_ELIGIBLE_CREDENTIAL",
  "LLM_CREDENTIAL_REVOKED",
  "LLM_CREDENTIAL_DISABLED",
  "LLM_CREDENTIAL_EXPIRED",
  "LLM_CREDENTIAL_SECRET_MISSING",
  "LLM_PROVIDER_DISABLED",
  "LLM_VAULT_UNAVAILABLE",
]);

/** Status-based retry classification; the gateway policy overrides a provider's own suggestion. */
export function isRetryableError(info: ModelCallErrorInfo): boolean {
  if (info.cancelled) return false;
  if (info.auth || info.quota) return false;
  if (info.status !== undefined) {
    if ([400, 401, 403, 404, 409].includes(info.status)) return false;
    return RETRYABLE_STATUSES.has(info.status);
  }
  if (info.timeout) return true;
  if (info.type === "network" || info.type === "transport_error") {
    return info.retryable !== false;
  }
  return false;
}

export function backoffDelay(
  attempt: number,
  policy: Pick<RetryPolicy, "baseDelayMs" | "factor" | "maxDelayMs" | "jitterRatio">,
  random: () => number,
): number {
  const exponential = Math.min(
    policy.maxDelayMs,
    policy.baseDelayMs * policy.factor ** Math.max(0, attempt - 1),
  );
  const jitter = exponential * policy.jitterRatio;
  const value = exponential - jitter + random() * (jitter * 2);
  return Math.max(0, Math.round(value));
}

const SECRET_PATTERN =
  /(sk-[A-Za-z0-9_-]{8,})|(Bearer\s+[A-Za-z0-9._-]+)|((?:api[_-]?key|authorization|x-api-key)["'\s:=]+[^\s,;]+)/gi;

/** Provider error text is untrusted transport text; cap it and remove obvious credentials. */
export function sanitizeModelErrorMessage(message: unknown): string {
  const text = typeof message === "string" ? message : String(message ?? "");
  return text.replace(SECRET_PATTERN, "[REDACTED]").slice(0, 400);
}

function errorInfo(
  cause: unknown,
  context: { cancelled: boolean; deadlineExpired: boolean },
): ModelCallErrorInfo {
  if (cause instanceof ModelTransportError) {
    const info = cause.info;
    const cancelled = info.cancelled || context.cancelled;
    return {
      ...info,
      type: info.type || "transport_error",
      message: sanitizeModelErrorMessage(info.message || cause.message),
      ...(cancelled ? { cancelled: true, retryable: false } : {}),
      ...(context.deadlineExpired && !cancelled ? { timeout: true, retryable: false } : {}),
    };
  }
  if (cause instanceof ModelGatewayError) return cause.info;
  const name = cause instanceof Error ? cause.name : "Error";
  const message = sanitizeModelErrorMessage(cause instanceof Error ? cause.message : cause);
  if (context.cancelled) {
    return { type: "aborted", message, cancelled: true, retryable: false };
  }
  if (context.deadlineExpired) {
    return { type: "timeout", message, timeout: true, retryable: false };
  }
  if (name === "AbortError") {
    return {
      type: "timeout",
      message: "the model attempt timed out",
      timeout: true,
      retryable: true,
    };
  }
  return { type: name, message, retryable: true };
}

async function waitForRetry(
  delayMs: number,
  signal: AbortSignal | undefined,
  sleep: (ms: number) => Promise<void>,
): Promise<void> {
  class RetryAborted extends Error {}
  if (!signal) {
    await sleep(delayMs);
    return;
  }
  if (signal.aborted) throw new RetryAborted("aborted");
  let onAbort: (() => void) | undefined;
  try {
    await Promise.race([
      sleep(delayMs),
      new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(new RetryAborted("aborted"));
        signal.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } finally {
    // The listener must not outlive the backoff wait (a long-lived run signal would otherwise
    // accumulate one listener per retry).
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

function cancelledError(attempts: readonly ModelAttemptOutcome[]): ModelGatewayError {
  const info: ModelCallErrorInfo = {
    type: "aborted",
    message: "Model call cancelled",
    cancelled: true,
    retryable: false,
  };
  return new ModelGatewayError(info.message, info, attempts);
}

function deadlineError(attempts: readonly ModelAttemptOutcome[]): ModelGatewayError {
  const info: ModelCallErrorInfo = {
    type: "timeout",
    message: "Model call deadline expired",
    timeout: true,
    retryable: false,
  };
  return new ModelGatewayError(info.message, info, attempts);
}

function dedupeModels(models: readonly ModelFallbackReference[]): ModelFallbackReference[] {
  const seen = new Set<string>();
  const result: ModelFallbackReference[] = [];
  for (const model of models) {
    const key = `${model.providerId}\u0000${model.modelId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(model);
  }
  return result;
}

/** Type guard for callers classifying gateway errors without importing `LlmError`. */
export function isTypedLlmError(cause: unknown): cause is LlmError {
  return isLlmError(cause);
}

export function createModelGateway(config: ModelGatewayConfig): ModelGateway {
  const retry: RetryPolicy = { ...DEFAULT_RETRY_POLICY, ...config.retry };
  if (!Number.isInteger(retry.maxAttempts) || retry.maxAttempts < 1) {
    throw new DomainError(
      "ModelGateway retry.maxAttempts must be a positive integer",
      "MODEL_GATEWAY_CONFIG",
      500,
    );
  }
  if (!Number.isInteger(retry.attemptTimeoutMs) || retry.attemptTimeoutMs < 1) {
    throw new DomainError(
      "ModelGateway retry.attemptTimeoutMs must be a positive integer",
      "MODEL_GATEWAY_CONFIG",
      500,
    );
  }
  const now = config.now ?? (() => Date.now());
  const random = config.random ?? Math.random;
  const sleep = config.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));

  async function attemptOnce(input: {
    model: ModelReference;
    credential: ResolvedModelCredential;
    request: ModelCallInput;
    attempt: number;
    deadlineAt: number | undefined;
  }): Promise<{
    response: ModelOutput["message"];
    finishReason: string;
    rawFinishReason?: string;
    usage: TokenUsage;
    responseId?: string;
    providerMetadata?: Record<string, unknown>;
    attempt: ModelAttemptOutcome;
  }> {
    const { model, credential, request, attempt, deadlineAt } = input;
    const startedAt = now();
    const attemptContext: ModelAttemptContext = {
      attempt,
      maxAttempts: retry.maxAttempts,
      providerId: credential.providerId,
      providerKind: credential.providerKind,
      modelId: model.modelId,
      credentialId: credential.credentialId,
      funding: credential.funding,
      startedAt,
    };
    await request.lifecycle?.beforeAttempt?.(attemptContext);

    const controller = new AbortController();
    let timedOut = false;
    const onCallerAbort = () => controller.abort();
    if (request.abortSignal) {
      if (request.abortSignal.aborted) controller.abort();
      else request.abortSignal.addEventListener("abort", onCallerAbort, { once: true });
    }
    const remainingDeadline =
      deadlineAt === undefined ? Number.POSITIVE_INFINITY : Math.max(0, deadlineAt - now());
    const timeoutMs = Math.min(retry.attemptTimeoutMs, remainingDeadline);
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    // Do not keep the process alive just for a provider timeout.
    timer.unref?.();

    const transportRequest: TransportInput = {
      providerKind: credential.providerKind,
      providerScope: credential.providerScope,
      baseUrl: credential.baseUrl,
      modelId: model.modelId,
      apiKey: credential.apiKey,
      system: undefined,
      messages: request.messages,
      tools: request.tools,
      ...(request.maxOutputTokens !== undefined
        ? { maxOutputTokens: request.maxOutputTokens }
        : {}),
      ...(request.toolChoice ? { toolChoice: request.toolChoice } : {}),
      ...(request.providerOptions ? { providerOptions: request.providerOptions } : {}),
      abortSignal: controller.signal,
    };

    let transportResult: Awaited<ReturnType<ModelTransport["generate"]>>;
    try {
      transportResult = await config.transport.generate(transportRequest);
    } catch (cause) {
      const deadlineExpired =
        deadlineAt !== undefined && now() >= deadlineAt && !request.abortSignal?.aborted;
      const cancelled = Boolean(request.abortSignal?.aborted) && !deadlineExpired;
      const info = errorInfo(cause, { cancelled, deadlineExpired });
      if (timedOut && !cancelled) {
        info.timeout = true;
        info.type = "timeout";
        info.message = info.message || "the model attempt timed out";
        info.retryable = !deadlineExpired;
      }
      const usage = normalizeProviderUsage(info.usage ?? null);
      const outcome: ModelAttemptOutcome = {
        providerId: credential.providerId,
        providerKind: credential.providerKind,
        modelId: model.modelId,
        credentialId: credential.credentialId,
        funding: credential.funding,
        attempt,
        status: "error",
        reachedModel: info.reachedModel ?? true,
        usage,
        error: info,
        durationMs: now() - startedAt,
      };
      try {
        await request.lifecycle?.afterAttempt?.(outcome);
      } finally {
        clearTimeout(timer);
        request.abortSignal?.removeEventListener("abort", onCallerAbort);
      }
      throw new ModelGatewayError("Model attempt failed", info, [outcome]);
    }

    clearTimeout(timer);
    request.abortSignal?.removeEventListener("abort", onCallerAbort);
    const usage = normalizeProviderUsage(transportResult.usage);
    const outcome: ModelAttemptOutcome = {
      providerId: credential.providerId,
      providerKind: credential.providerKind,
      modelId: model.modelId,
      credentialId: credential.credentialId,
      funding: credential.funding,
      attempt,
      status: "ok",
      reachedModel: true,
      usage,
      finishReason: transportResult.finishReason,
      ...(transportResult.rawFinishReason !== undefined
        ? { rawFinishReason: transportResult.rawFinishReason }
        : {}),
      durationMs: now() - startedAt,
    };
    // Accounting/trace errors from afterAttempt must propagate as-is: they are not provider
    // failures and must never trigger a retry or a second settlement.
    await request.lifecycle?.afterAttempt?.(outcome);
    return {
      response: transportResult.message,
      finishReason: transportResult.finishReason,
      ...(transportResult.rawFinishReason !== undefined
        ? { rawFinishReason: transportResult.rawFinishReason }
        : {}),
      usage,
      attempt: outcome,
      ...(transportResult.responseId ? { responseId: transportResult.responseId } : {}),
      ...(transportResult.providerMetadata
        ? { providerMetadata: transportResult.providerMetadata }
        : {}),
    };
  }

  return {
    async generate(request: ModelCallInput): Promise<ModelOutput> {
      const models = dedupeModels([request.model, ...(request.fallbackModels ?? [])]);
      const deadlineAt =
        request.deadlineAt ??
        (retry.totalDeadlineMs > 0 ? now() + retry.totalDeadlineMs : undefined);
      const attempts: ModelAttemptOutcome[] = [];
      let lastError: ModelCallErrorInfo | undefined;
      let lastMessage = "Model call failed";

      for (const [modelIndex, model] of models.entries()) {
        if (request.abortSignal?.aborted) throw cancelledError(attempts);
        if (deadlineAt !== undefined && now() >= deadlineAt) throw deadlineError(attempts);

        // 1. Resolve ordered credential candidates for this model. A typed resolution failure is
        //    thrown as-is; only a configured fallback model may be tried after a credential-availability
        //    failure (never after a policy/allowlist/expiry error).
        let credentials: readonly ResolvedModelCredential[];
        try {
          // A fallback model may pin a different funding path than the primary (cross-model
          // platform fallback after a BYOK model fails). Dropping the explicit BYOK credential for
          // that fallback keeps selection on the platform path; the caller never names a platform
          // credential (the resolver routes it internally).
          const modelFunding = model.funding ?? request.funding;
          const modelCredentialId =
            model.funding !== undefined && model.funding !== request.funding
              ? undefined
              : request.credentialId;
          const resolution = await config.resolveCredentials.resolve({
            orgId: request.orgId,
            model: { providerId: model.providerId, modelId: model.modelId },
            ...(modelCredentialId ? { credentialId: modelCredentialId } : {}),
            ...(modelFunding ? { funding: modelFunding } : {}),
            ...(request.userId ? { userId: request.userId } : {}),
            ...(request.agentType ? { agentType: request.agentType } : {}),
            ...(request.channel ? { channel: request.channel } : {}),
          });
          if (!resolution.ok) throw resolution.error;
          credentials = resolution.credentials;
          if (credentials.length === 0) {
            throw llmError(
              "LLM_NO_ELIGIBLE_CREDENTIAL",
              "No eligible LLM credential is available",
              {
                model,
              },
            );
          }
        } catch (cause) {
          if (isLlmError(cause)) {
            const code = cause.llmCode;
            if (modelIndex < models.length - 1 && FALLBACK_ELIGIBLE_CODES.has(code)) {
              lastError = { type: code, message: cause.message, retryable: false };
              lastMessage = cause.message;
              continue;
            }
            throw cause;
          }
          throw cause;
        }

        // 2. Try each candidate credential in order; each gets the full per-attempt retry budget.
        for (const credential of credentials) {
          for (let attempt = 1; attempt <= retry.maxAttempts; attempt += 1) {
            if (request.abortSignal?.aborted) throw cancelledError(attempts);
            if (deadlineAt !== undefined && now() >= deadlineAt) throw deadlineError(attempts);
            try {
              const result = await attemptOnce({
                model,
                credential,
                request,
                attempt,
                deadlineAt,
              });
              attempts.push(result.attempt);
              return {
                providerId: credential.providerId,
                providerKind: credential.providerKind,
                modelId: model.modelId,
                credentialId: credential.credentialId,
                funding: credential.funding,
                message: result.response,
                finishReason: result.finishReason,
                ...(result.rawFinishReason !== undefined
                  ? { rawFinishReason: result.rawFinishReason }
                  : {}),
                usage: result.usage,
                attempts: [...attempts],
                ...(result.responseId ? { responseId: result.responseId } : {}),
                ...(result.providerMetadata ? { providerMetadata: result.providerMetadata } : {}),
              };
            } catch (cause) {
              if (!(cause instanceof ModelGatewayError)) throw cause;
              lastError = cause.info;
              lastMessage = cause.message;
              attempts.push(...cause.attempts);
              if (cause.info.cancelled) throw cause;
              const retryable = isRetryableError(cause.info);
              const longRetryAfter =
                cause.info.retryAfterMs !== undefined &&
                cause.info.retryAfterMs >= retry.retryAfterMaxMs;
              const canRetry = retryable && attempt < retry.maxAttempts && !longRetryAfter;
              if (!canRetry) {
                // This credential is exhausted or the failure is not retryable for it:
                // move on to the next configured credential candidate (if any).
                break;
              }
              let delay: number;
              if (
                cause.info.retryAfterMs !== undefined &&
                cause.info.retryAfterMs < retry.retryAfterMaxMs
              ) {
                delay = Math.max(0, cause.info.retryAfterMs);
              } else {
                delay = backoffDelay(attempt, retry, random);
              }
              if (deadlineAt !== undefined && now() + delay >= deadlineAt) {
                throw new ModelGatewayError(
                  "Model call deadline expired before retry",
                  {
                    ...cause.info,
                    type: "timeout",
                    timeout: true,
                    retryable: false,
                  },
                  attempts,
                );
              }
              try {
                await waitForRetry(delay, request.abortSignal, sleep);
              } catch {
                throw cancelledError(attempts);
              }
            }
          }
          // Credential exhausted; the outer loop tries the next candidate credential.
        }

        // 3. Every candidate credential for this model failed. A configured fallback model is tried
        //    only after retryable exhaustion (or a Retry-After beyond the wait cap).
        const retryableExhausted = lastError ? isRetryableError(lastError) : false;
        const longRetryAfter =
          lastError?.retryAfterMs !== undefined && lastError.retryAfterMs >= retry.retryAfterMaxMs;
        if (modelIndex < models.length - 1 && (retryableExhausted || longRetryAfter)) {
          continue;
        }
        throw new ModelGatewayError(
          lastMessage,
          lastError ?? {
            type: "model_failed",
            message: lastMessage,
            retryable: false,
          },
          attempts,
        );
      }

      throw new ModelGatewayError(
        lastMessage,
        lastError ?? {
          type: "model_failed",
          message: lastMessage,
          retryable: false,
        },
        attempts,
      );
    },
  };
}

/** Aggregate usage across every attempt of a model call (per-attempt rows own raw usage). */
export function aggregateAttemptUsage(attempts: readonly ModelAttemptOutcome[]): TokenUsage {
  return sumUsage(attempts.map((attempt) => attempt.usage));
}
