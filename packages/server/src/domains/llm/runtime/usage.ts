import { TOKEN_USAGE_FIELDS, type TokenUsage, type TokenUsageField } from "./types";

/**
 * Usage normalisation (moved from `agent/native/usage.ts`).
 *
 * The AI SDK already normalises provider token shapes into `inputTokens`/`outputTokens`/
 * `inputTokenDetails`/`outputTokenDetails` (`LanguageModelUsage`). We still read the provider raw
 * usage as a fallback for any detail the SDK did not copy, because a wrong/missing detail must not
 * turn into a silent zero: absent fields stay `null` and are listed in `unknown`.
 *
 * Recorded provider shapes (OpenAI chat/completions, Anthropic messages) are accepted directly too
 * so adapter fixture tests can assert the same normalised contract without a live provider.
 */

type LooseRecord = Record<string, unknown>;

function asRecord(value: unknown): LooseRecord | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as LooseRecord)
    : undefined;
}

function count(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function firstCount(...values: unknown[]): number | null {
  for (const value of values) {
    const parsed = count(value);
    if (parsed !== null) return parsed;
  }
  return null;
}

function detail(record: LooseRecord | undefined, keys: readonly string[]): unknown {
  if (!record) return undefined;
  for (const key of keys) {
    if (key in record) return record[key];
  }
  return undefined;
}

function missing(items: TokenUsageField[]): TokenUsageField[] {
  return TOKEN_USAGE_FIELDS.filter((field) => items.includes(field));
}

/**
 * Normalise one provider attempt's usage.
 *
 * Accepted inputs:
 * - AI SDK `LanguageModelUsage` (`inputTokens`, `outputTokens`, `totalTokens`, `inputTokenDetails`,
 *   `outputTokenDetails`, `raw`);
 * - raw OpenAI usage (`prompt_tokens`, `completion_tokens`, `total_tokens`);
 * - raw Anthropic usage (`input_tokens`, `output_tokens`, `cache_*_input_tokens`);
 * - `null`/`undefined` when the provider reported none (all fields unknown).
 *
 * A reported `0` is known. A missing detail is never silently zero. `total` is not derived here
 * from input+output: providers differ on cached-token inclusion and the SDK's own total is trusted
 * when present, otherwise it stays unknown.
 */
export function normalizeProviderUsage(
  usage: unknown,
  options: { costMicros?: number | null; costUnknown?: boolean } = {},
): TokenUsage {
  const record = asRecord(usage);
  const raw = asRecord(record?.raw);
  const inputDetails =
    asRecord(record?.inputTokenDetails) ?? asRecord(record?.prompt_tokens_details) ?? undefined;
  const outputDetails =
    asRecord(record?.outputTokenDetails) ??
    asRecord(record?.completion_tokens_details) ??
    undefined;

  const input = firstCount(
    record?.inputTokens,
    record?.prompt_tokens,
    record?.input_tokens,
    raw?.prompt_tokens,
    raw?.input_tokens,
  );
  const output = firstCount(
    record?.outputTokens,
    record?.completion_tokens,
    record?.output_tokens,
    raw?.completion_tokens,
    raw?.output_tokens,
  );
  const total = firstCount(
    record?.totalTokens,
    record?.total_tokens,
    raw?.total_tokens,
    raw?.totalTokens,
  );
  const cacheRead = firstCount(
    record?.cacheReadTokens,
    record?.cache_read_input_tokens,
    detail(inputDetails, ["cacheReadTokens", "cached_tokens", "cache_read_tokens"]),
    detail(asRecord(raw?.prompt_tokens_details), ["cached_tokens"]),
    raw?.cache_read_input_tokens,
  );
  const cacheWrite = firstCount(
    record?.cacheWriteTokens,
    record?.cache_creation_input_tokens,
    detail(inputDetails, ["cacheWriteTokens", "cache_creation_tokens"]),
    raw?.cache_creation_input_tokens,
  );
  const reasoning = firstCount(
    record?.reasoningTokens,
    record?.reasoning_tokens,
    detail(outputDetails, ["reasoningTokens", "reasoning_tokens"]),
    detail(asRecord(raw?.completion_tokens_details), ["reasoning_tokens"]),
  );

  const unknown: TokenUsageField[] = [];
  if (input === null) unknown.push("input");
  if (output === null) unknown.push("output");
  if (total === null) unknown.push("total");
  if (cacheRead === null) unknown.push("cacheRead");
  if (cacheWrite === null) unknown.push("cacheWrite");
  if (reasoning === null) unknown.push("reasoning");

  const suppliedCost =
    typeof options.costMicros === "number" &&
    Number.isSafeInteger(options.costMicros) &&
    options.costMicros >= 0
      ? options.costMicros
      : null;
  const costUnknown = options.costUnknown ?? suppliedCost === null;

  return {
    input,
    output,
    total,
    cacheRead,
    cacheWrite,
    reasoning,
    unknown: missing(unknown),
    costMicros: suppliedCost,
    costUnknown,
    raw: record?.raw ?? null,
  };
}

export function emptyUsage(): TokenUsage {
  return normalizeProviderUsage(null);
}

/**
 * Sum usage across attempts. A field is known only when every attempt reported it; a partially
 * unknown total stays `null` + flagged instead of being presented as complete. `raw` is omitted from
 * aggregates (the per-attempt rows own the raw payload).
 */
export function sumUsage(usages: readonly TokenUsage[]): TokenUsage {
  if (usages.length === 0) return emptyUsage();
  const sumField = (field: TokenUsageField): number | null =>
    usages.every((usage) => usage[field] !== null)
      ? usages.reduce((total, usage) => total + (usage[field] as number), 0)
      : null;
  const input = sumField("input");
  const output = sumField("output");
  const total = sumField("total");
  const cacheRead = sumField("cacheRead");
  const cacheWrite = sumField("cacheWrite");
  const reasoning = sumField("reasoning");
  const unknown: TokenUsageField[] = [];
  if (input === null) unknown.push("input");
  if (output === null) unknown.push("output");
  if (total === null) unknown.push("total");
  if (cacheRead === null) unknown.push("cacheRead");
  if (cacheWrite === null) unknown.push("cacheWrite");
  if (reasoning === null) unknown.push("reasoning");
  const costsKnown = usages.every((usage) => !usage.costUnknown && usage.costMicros !== null);
  return {
    input,
    output,
    total,
    cacheRead,
    cacheWrite,
    reasoning,
    unknown: missing(unknown),
    costMicros: costsKnown
      ? usages.reduce((sum, usage) => sum + (usage.costMicros as number), 0)
      : null,
    costUnknown: !costsKnown,
    raw: null,
  };
}

/**
 * Tokens to charge against a run envelope for one attempt: the provider's total when reported,
 * otherwise input+output when both are known, otherwise 0 — with the unknown fields kept on the
 * usage and trace so an under-count is visible rather than presented as exact.
 */
export function chargeableTokens(usage: TokenUsage): number {
  if (usage.total !== null) return usage.total;
  if (usage.input !== null && usage.output !== null) return usage.input + usage.output;
  return 0;
}

export function unknownUsageFields(usage: TokenUsage): TokenUsageField[] {
  return [...usage.unknown];
}
