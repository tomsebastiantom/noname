import { DEFAULT_TRACE_POLICY, prepareTraceUsageRaw } from "./payloads";
import {
  type NormalizedTokenUsage,
  TOKEN_USAGE_FIELDS,
  type TokenUsageField,
  type TokenUsageInput,
  type TracePolicy,
} from "./types";
import { traceError } from "./validation";

function usageCount(value: unknown, field: TokenUsageField): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw traceError(
      "TRACE_INVALID_USAGE",
      `usage.${field} must be a non-negative integer; omit it when the provider does not report it`,
      { field },
    );
  }
  return value;
}

function costMicros(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw traceError(
      "TRACE_INVALID_USAGE",
      "usage.costMicros must be a non-negative integer; omit it and let costUnknown be true",
      { field: "costMicros" },
    );
  }
  return value;
}

/**
 * Normalise provider usage without ever inventing values.
 *
 * A missing detail is recorded in `unknownFields`; passing `0` is a real reported zero. Total
 * is not derived from input + output — providers differ on whether cached tokens are included,
 * and a derived total would silently disagree with the provider's accounting.
 */
export function normalizeTokenUsage(
  input?: TokenUsageInput | null,
  policy: TracePolicy = DEFAULT_TRACE_POLICY,
): NormalizedTokenUsage {
  const source = input ?? {};
  const inputTokens = usageCount(source.input, "input");
  const outputTokens = usageCount(source.output, "output");
  const totalTokens = usageCount(source.total, "total");
  const cacheRead = usageCount(source.cacheRead, "cacheRead");
  const cacheWrite = usageCount(source.cacheWrite, "cacheWrite");
  const reasoning = usageCount(source.reasoning, "reasoning");
  const values: Record<TokenUsageField, number | null> = {
    input: inputTokens,
    output: outputTokens,
    total: totalTokens,
    cacheRead,
    cacheWrite,
    reasoning,
  };
  const unknownFields = TOKEN_USAGE_FIELDS.filter((field) => values[field] === null);
  const micros = costMicros(source.costMicros);
  return {
    input: inputTokens,
    output: outputTokens,
    total: totalTokens,
    cacheRead,
    cacheWrite,
    reasoning,
    unknownFields: [...unknownFields],
    costMicros: micros,
    costUnknown: source.costUnknown === true || micros === null,
    rawJson: prepareTraceUsageRaw(source.raw, policy),
  };
}
