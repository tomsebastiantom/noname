import { DomainError } from "../../../kernel/errors/domain-error";
import {
  type AgentStopCause,
  MODEL_PROVIDERS,
  type ModelAttemptContext,
  type ModelAttemptOutcome,
  type ModelCallErrorInfo,
  type ModelCallRequest,
  type ModelGateway,
  ModelGatewayError,
  type ModelProviderName,
  type ModelResponse,
  type ModelTarget,
  type ModelTransport,
  ModelTransportError,
  type TokenUsage,
  type TransportRequest,
} from "./types";
import { normalizeProviderUsage, sumUsage } from "./usage";

/**
 * AR-C1 model gateway (synthesis C-8/C-10).
 *
 * One owner of the provider retry policy, credential/model resolution, allowlist, usage
 * normalisation and attempt accounting. The transport is a single-step provider adapter; this
 * module never executes tools or loops over model calls itself.
 *
 * Retry policy is ours, not provider default: retry only 408/425/429/5xx/network (and a
 * per-attempt timeout), never 400/401/403/404/409/quota/caller abort; honour Retry-After when it
 * is < 60 s; capped exponential backoff with jitter; an explicit attempt cap per target; a total
 * deadline distinct from each attempt timeout. Every provider attempt is reported to the caller's
 * attempt lifecycle, including failed/discarded ones, so budget and trace see the real calls.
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
  /** `provider/model` specs allowed to reach the provider. A request outside the list fails closed. */
  allowedModels: readonly string[];
  defaultModel: string;
  retry?: Partial<RetryPolicy>;
  transport: ModelTransport;
  /** Vault first, env fallback is the caller's policy; null means no credential (auth failure). */
  resolveCredential: (input: {
    orgId: string;
    provider: ModelProviderName;
  }) => Promise<{ apiKey: string; source?: string } | null>;
  /** Injectable for deterministic backoff/jitter tests. */
  random?: () => number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export function parseModelSpec(spec: string): { provider: ModelProviderName; model: string } {
  const trimmed = spec.trim();
  const slash = trimmed.indexOf("/");
  const providerRaw = slash === -1 ? "openai" : trimmed.slice(0, slash);
  const model = slash === -1 ? trimmed : trimmed.slice(slash + 1);
  if (!(MODEL_PROVIDERS as readonly string[]).includes(providerRaw) || !model.trim()) {
    throw new ModelGatewayError(
      `Model configuration is invalid: unsupported provider or empty model for "${spec}"`,
      { type: "model_not_allowed", message: "model configuration is invalid", retryable: false },
      [],
    );
  }
  const provider = providerRaw as ModelProviderName;
  return { provider, model: model.trim() };
}

function modelTargets(request: ModelCallRequest, config: ModelGatewayConfig): ModelTarget[] {
  const allowed = new Set(config.allowedModels.map((entry) => entry.trim()));
  const specs = [request.modelSpec?.trim() || config.defaultModel];
  for (const fallback of request.fallbackSpecs ?? []) {
    if (fallback.trim()) specs.push(fallback.trim());
  }
  const unique = [...new Set(specs)];
  return unique.map((spec) => {
    const parsed = parseModelSpec(spec);
    if (!allowed.has(`${parsed.provider}/${parsed.model}`)) {
      throw new ModelGatewayError(
        `Model "${spec}" is not in the gateway allowlist`,
        {
          type: "model_not_allowed",
          message: "model is not allowed",
          retryable: false,
        },
        [],
      );
    }
    return { ...parsed, spec: `${parsed.provider}/${parsed.model}` };
  });
}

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
  await Promise.race([
    sleep(delayMs),
    new Promise<never>((_resolve, reject) => {
      const onAbort = () => reject(new RetryAborted("aborted"));
      signal.addEventListener("abort", onAbort, { once: true });
    }),
  ]);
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
    target: ModelTarget;
    spec: string;
    apiKey: string;
    request: ModelCallRequest;
    attempt: number;
    deadlineAt: number | undefined;
  }): Promise<{
    response: ModelResponse["message"];
    finishReason: string;
    rawFinishReason?: string;
    usage: TokenUsage;
    responseId?: string;
    providerMetadata?: Record<string, unknown>;
    attempt: ModelAttemptOutcome;
  }> {
    const { target, request, attempt, deadlineAt } = input;
    const startedAt = now();
    const attemptContext: ModelAttemptContext = {
      attempt,
      maxAttempts: retry.maxAttempts,
      provider: target.provider,
      model: target.model,
      spec: target.spec,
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

    const transportRequest: TransportRequest = {
      provider: target.provider,
      model: target.model,
      apiKey: input.apiKey,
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
        provider: target.provider,
        model: target.model,
        spec: target.spec,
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
      provider: target.provider,
      model: target.model,
      spec: target.spec,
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
    async generate(request: ModelCallRequest): Promise<ModelResponse> {
      const targets = modelTargets(request, config);
      const deadlineAt =
        request.deadlineAt ??
        (retry.totalDeadlineMs > 0 ? now() + retry.totalDeadlineMs : undefined);
      const attempts: ModelAttemptOutcome[] = [];
      let lastError: ModelCallErrorInfo | undefined;
      let lastMessage = "Model call failed";

      for (const [targetIndex, target] of targets.entries()) {
        const credential = await config.resolveCredential({
          orgId: request.orgId,
          provider: target.provider,
        });
        if (!credential?.apiKey) {
          const info: ModelCallErrorInfo = {
            type: "auth",
            message: `No credential is configured for ${target.provider}`,
            auth: true,
            retryable: false,
          };
          throw new ModelGatewayError(info.message, info, attempts);
        }

        for (let attempt = 1; attempt <= retry.maxAttempts; attempt += 1) {
          if (request.abortSignal?.aborted) {
            const info: ModelCallErrorInfo = {
              type: "aborted",
              message: "Model call cancelled",
              cancelled: true,
              retryable: false,
            };
            throw new ModelGatewayError(info.message, info, attempts);
          }
          if (deadlineAt !== undefined && now() >= deadlineAt) {
            const info: ModelCallErrorInfo = {
              type: "timeout",
              message: "Model call deadline expired",
              timeout: true,
              retryable: false,
            };
            throw new ModelGatewayError(info.message, info, attempts);
          }
          try {
            const result = await attemptOnce({
              target,
              spec: target.spec,
              apiKey: credential.apiKey,
              request,
              attempt,
              deadlineAt,
            });
            attempts.push(result.attempt);
            return {
              provider: target.provider,
              model: target.model,
              spec: target.spec,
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
              const exhausted = attempt >= retry.maxAttempts;
              if (retryable && (exhausted || longRetryAfter) && targetIndex < targets.length - 1) {
                break;
              }
              throw new ModelGatewayError(cause.message, cause.info, attempts);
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
              const info: ModelCallErrorInfo = {
                type: "aborted",
                message: "Model call cancelled",
                cancelled: true,
                retryable: false,
              };
              throw new ModelGatewayError(info.message, info, attempts);
            }
          }
        }
        // Retryable attempts on this target are exhausted; try the next target (fallback model).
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

export type { AgentStopCause };
