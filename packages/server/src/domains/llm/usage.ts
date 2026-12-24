import type {
  CursorPage,
  LlmFunding,
  LlmUsageBucket,
  LlmUsageRecordInput,
  LlmUsageRowDto,
  LlmUsageSummaryDto,
} from "@noname/contracts";
import {
  type CursorCodec,
  InvalidCursorError,
  pageCursorFingerprint,
  pageFromRows,
} from "../../kernel/http/pagination";
import { type LlmUsageRecord, toUsageRowDto } from "./entity";
import { llmError } from "./errors";
import type { LlmStoragePort, LlmUsageFilter, LlmUsageGroupBy, LlmUsageSum } from "./ports";

/**
 * Usage ledger (RFC §5.4, §6.3): one row per committed provider attempt, aggregated monthly by
 * credential → user → org, and by model/funding for dashboards.
 *
 * `llm_usage` starts at migration 0024 (no backfill): monthly caps count only rows written here.
 * The table is owned by `llm`; other domains record through the service port and never read it.
 */

const PERIOD_PATTERN = /^\d{4}-\d{2}$/;
/** Usage rows page newest first; the position is `[sort timestamp literal, row id]`. */
export const LLM_USAGE_CURSOR_KIND = "llm.usage";
export const LLM_USAGE_SORT = "createdAt:desc,id:desc";
export type LlmUsageCursorPosition = readonly [at: string, id: string];
const CURSOR_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})?$/;
const CURSOR_ID_MAX_LENGTH = 200;

/** The filter fields that bind a usage cursor to its query (never `limit`/`cursor`). */
export interface LlmUsagePageFingerprintInput {
  orgId: string;
  /** `own` / `org` for the org-facing view; omitted on the platform view. */
  scope?: string;
  period?: string;
  from?: Date;
  to?: Date;
  userId?: string;
  credentialId?: string;
  providerId?: string;
  funding?: LlmFunding;
  model?: string;
}

/** SHA-256 binding of the normalized usage filters + viewer scope; a cursor from another query is refused. */
export function llmUsageFingerprint(input: LlmUsagePageFingerprintInput): string {
  return pageCursorFingerprint({
    filters: {
      orgId: input.orgId,
      scope: input.scope ?? null,
      period: input.period ?? null,
      from: input.from?.toISOString() ?? null,
      to: input.to?.toISOString() ?? null,
      userId: input.userId ?? null,
      credentialId: input.credentialId ?? null,
      providerId: input.providerId ?? null,
      funding: input.funding ?? null,
      model: input.model ?? null,
    },
    sort: LLM_USAGE_SORT,
  });
}

/** Validate a decoded `[timestamp, id]` usage cursor position (malformed → `INVALID_CURSOR` 400). */
export function assertLlmUsageCursorPosition(raw: readonly unknown[]): LlmUsageCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    !CURSOR_TIMESTAMP_RE.test(raw[0]) ||
    typeof raw[1] !== "string" ||
    raw[1].length === 0 ||
    raw[1].length > CURSOR_ID_MAX_LENGTH
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

/** The UTC month key (`YYYY-MM`) used for monthly caps and aggregation. */
export function usagePeriodOf(date: Date): string {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

/**
 * The effective month filter of a usage query at one instant: an explicit `period` wins; a
 * `from`/`to` range is an instant range with **no** month filter; otherwise the current UTC month
 * at `now`. The HTTP layer resolves this **once** per request (from the service clock) and passes
 * the resulting period into the filters, the cursor fingerprint, the page read and the summary, so
 * a cursor from month M cannot be replayed in M+1 and page/summary always describe the same month.
 */
export function resolveUsagePeriod(
  input: { period?: string; from?: Date; to?: Date },
  now: Date,
): string | undefined {
  if (input.period !== undefined) return input.period;
  if (input.from !== undefined || input.to !== undefined) return undefined;
  return usagePeriodOf(now);
}

/**
 * UTC microsecond cursor literal for a `Date`, matching the Postgres cursor projection
 * `to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`. The in-memory store
 * emits the same shape and compares by parsed instant, so both adapters round-trip one cursor form.
 */
export function usageCursorLiteral(at: Date): string {
  // Date carries millisecond precision; pad the remaining three microsecond digits with zeros.
  return `${at.toISOString().slice(0, -1)}000Z`;
}

export function isValidPeriod(period: string): boolean {
  if (!PERIOD_PATTERN.test(period)) return false;
  const month = Number(period.slice(5, 7));
  return month >= 1 && month <= 12;
}

/** Map a provider `TokenUsage` (input/output/total, each nullable) onto ledger counters. */
export function tokensFromProviderUsage(usage: {
  input: number | null;
  output: number | null;
  total: number | null;
}): { tokensIn: number; tokensOut: number; tokensTotal: number } {
  const tokensIn = usage.input ?? 0;
  const tokensOut = usage.output ?? 0;
  return {
    tokensIn,
    tokensOut,
    tokensTotal: usage.total ?? tokensIn + tokensOut,
  };
}

export interface NormalizedUsageRecord {
  orgId: string;
  userId: string | null;
  agentType: string | null;
  runId: string | null;
  taskId: string | null;
  credentialId: string | null;
  providerId: string | null;
  funding: LlmFunding;
  model: string;
  tokensIn: number;
  tokensOut: number;
  tokensTotal: number;
  period: string;
}

function cleanTokenCount(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw llmError("LLM_INVALID_SELECTION", `${field} must be a non-negative integer`, { field });
  }
  return value;
}

/**
 * Validate and normalise one usage record. `tokensTotal` defaults to input+output; `period` defaults
 * to the UTC month of `now`. Attribution ids (`runId`/`taskId`) are opaque: the ledger never reads
 * another domain's rows.
 */
export function normalizeUsageRecord(input: LlmUsageRecordInput, now: Date): NormalizedUsageRecord {
  const orgId = input.orgId?.trim();
  if (!orgId) {
    throw llmError("LLM_INVALID_SELECTION", "usage requires an orgId", { field: "orgId" });
  }
  const model = input.model?.trim();
  if (!model) {
    throw llmError("LLM_INVALID_SELECTION", "usage requires a model id", { field: "model" });
  }
  const tokensIn = cleanTokenCount(input.tokensIn, "tokensIn");
  const tokensOut = cleanTokenCount(input.tokensOut, "tokensOut");
  const tokensTotal =
    input.tokensTotal === undefined
      ? tokensIn + tokensOut
      : cleanTokenCount(input.tokensTotal, "tokensTotal");
  const period = input.period ?? usagePeriodOf(now);
  if (!isValidPeriod(period)) {
    throw llmError("LLM_INVALID_SELECTION", "usage period must be YYYY-MM", { field: "period" });
  }
  return {
    orgId,
    userId: input.userId?.trim() || null,
    agentType: input.agentType?.trim() || null,
    runId: input.runId?.trim() || null,
    taskId: input.taskId?.trim() || null,
    credentialId: input.credentialId?.trim() || null,
    providerId: input.providerId?.trim() || null,
    funding: input.funding,
    model,
    tokensIn,
    tokensOut,
    tokensTotal,
    period,
  };
}

/** Record one usage row and return the DTO. */
export async function recordUsage(
  storage: LlmStoragePort,
  input: LlmUsageRecordInput,
  options: { now?: Date; id?: string } = {},
): Promise<LlmUsageRowDto> {
  const now = options.now ?? new Date();
  const normalized = normalizeUsageRecord(input, now);
  const record = await storage.insertUsage({
    ...normalized,
    ...(options.id ? { id: options.id } : {}),
    createdAt: now,
  });
  return toUsageRowDto(record);
}

function filterFor(input: {
  orgId: string;
  /** Omitted for a from/to-only range query (spans months). */
  period?: string;
  funding?: LlmFunding;
  userId?: string;
  credentialId?: string;
  providerId?: string;
  model?: string;
  from?: Date;
  to?: Date;
  limit?: number;
}): LlmUsageFilter {
  return {
    orgId: input.orgId,
    ...(input.period !== undefined ? { period: input.period } : {}),
    ...(input.funding ? { funding: input.funding } : {}),
    ...(input.userId ? { userId: input.userId } : {}),
    ...(input.credentialId ? { credentialId: input.credentialId } : {}),
    ...(input.providerId ? { providerId: input.providerId } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.from ? { from: input.from } : {}),
    ...(input.to ? { to: input.to } : {}),
    ...(input.limit ? { limit: input.limit } : {}),
  };
}

/** Tokens used this period at org, user and credential scope in one funding path. */
export async function monthlyUsageByScope(
  storage: LlmStoragePort,
  input: {
    orgId: string;
    period: string;
    funding?: LlmFunding;
    userId?: string | null;
    credentialId?: string | null;
  },
): Promise<{ org: number; user: number | null; credential: number | null }> {
  const org = await storage.sumUsage(
    filterFor({
      orgId: input.orgId,
      period: input.period,
      ...(input.funding ? { funding: input.funding } : {}),
    }),
  );
  const user = input.userId
    ? await storage.sumUsage(
        filterFor({
          orgId: input.orgId,
          period: input.period,
          ...(input.funding ? { funding: input.funding } : {}),
          userId: input.userId,
        }),
      )
    : null;
  const credential = input.credentialId
    ? await storage.sumUsage(
        filterFor({
          orgId: input.orgId,
          period: input.period,
          ...(input.funding ? { funding: input.funding } : {}),
          credentialId: input.credentialId,
        }),
      )
    : null;
  return {
    org: org.tokensTotal,
    user: user?.tokensTotal ?? null,
    credential: credential?.tokensTotal ?? null,
  };
}

function bucketOf(key: string | null, sum: LlmUsageSum): LlmUsageBucket {
  return {
    key,
    tokensIn: sum.tokensIn,
    tokensOut: sum.tokensOut,
    tokensTotal: sum.tokensTotal,
    runs: sum.runs,
  };
}

function normalizeBuckets(rows: readonly LlmUsageBucket[]): LlmUsageBucket[] {
  return [...rows].sort((a, b) => {
    if (b.tokensTotal !== a.tokensTotal) return b.tokensTotal - a.tokensTotal;
    return (a.key ?? "").localeCompare(b.key ?? "");
  });
}

/**
 * Usage summary: total, per-credential, per-user, per-model and per-funding.
 *
 * - Monthly query: pass `period` (or nothing → current UTC month); rows are restricted to that month.
 * - Range query: pass `from`/`to` without `period`; rows are restricted to the instant range across
 *   months (no month filter is added). `period` in the result is then the month of `from` (or `now`).
 * - Both: the explicit period narrows the month and `from`/`to` narrow further inside it.
 */
export async function summarizeUsage(
  storage: LlmStoragePort,
  input: {
    orgId: string;
    period?: string;
    funding?: LlmFunding;
    userId?: string;
    credentialId?: string;
    providerId?: string;
    model?: string;
    from?: Date;
    to?: Date;
    now?: Date;
  },
): Promise<LlmUsageSummaryDto> {
  const now = input.now ?? new Date();
  const rangeOnly =
    input.period === undefined && (input.from !== undefined || input.to !== undefined);
  const period = input.period ?? usagePeriodOf(input.from ?? now);
  if (!isValidPeriod(period)) {
    throw llmError("LLM_INVALID_SELECTION", "usage period must be YYYY-MM", { field: "period" });
  }
  const filter = filterFor({
    orgId: input.orgId,
    // A from/to-only query spans months; adding the current month would drop prior-month rows.
    ...(rangeOnly ? {} : { period }),
    ...(input.funding ? { funding: input.funding } : {}),
    ...(input.userId ? { userId: input.userId } : {}),
    ...(input.credentialId ? { credentialId: input.credentialId } : {}),
    ...(input.providerId ? { providerId: input.providerId } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.from ? { from: input.from } : {}),
    ...(input.to ? { to: input.to } : {}),
  });
  const [total, byCredential, byUser, byModel, byFunding] = await Promise.all([
    storage.sumUsage(filter),
    storage.aggregateUsage(filter, "credential"),
    storage.aggregateUsage(filter, "user"),
    storage.aggregateUsage(filter, "model"),
    storage.aggregateUsage(filter, "funding"),
  ]);
  return {
    orgId: input.orgId,
    period,
    total: {
      tokensIn: total.tokensIn,
      tokensOut: total.tokensOut,
      tokensTotal: total.tokensTotal,
      runs: total.runs,
    },
    byCredential: normalizeBuckets(byCredential.map((row) => bucketOf(row.key, row))),
    byUser: normalizeBuckets(byUser.map((row) => bucketOf(row.key, row))),
    byModel: normalizeBuckets(byModel.map((row) => bucketOf(row.key, row))),
    byFunding: normalizeBuckets(byFunding.map((row) => bucketOf(row.key, row))),
  };
}

export interface LlmUsageListInput {
  orgId: string;
  period?: string;
  from?: Date;
  to?: Date;
  userId?: string;
  credentialId?: string;
  providerId?: string;
  funding?: LlmFunding;
  model?: string;
  now?: Date;
}

/**
 * Normalize the period/range rule shared by the row reads:
 * explicit period → that month; from/to only → instant range across months (no month filter);
 * neither → current UTC month.
 */
function listFilterFor(input: LlmUsageListInput): LlmUsageFilter {
  const now = input.now ?? new Date();
  const periodFilter = resolveUsagePeriod(input, now);
  if (periodFilter !== undefined && !isValidPeriod(periodFilter)) {
    throw llmError("LLM_INVALID_SELECTION", "usage period must be YYYY-MM", { field: "period" });
  }
  return filterFor({
    orgId: input.orgId,
    ...(periodFilter ? { period: periodFilter } : {}),
    ...(input.userId ? { userId: input.userId } : {}),
    ...(input.credentialId ? { credentialId: input.credentialId } : {}),
    ...(input.providerId ? { providerId: input.providerId } : {}),
    ...(input.funding ? { funding: input.funding } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.from ? { from: input.from } : {}),
    ...(input.to ? { to: input.to } : {}),
  });
}

export async function listUsage(
  storage: LlmStoragePort,
  input: LlmUsageListInput & { limit?: number },
): Promise<LlmUsageRowDto[]> {
  const filter = listFilterFor(input);
  const rows = await storage.listUsage({
    ...filter,
    ...(input.limit ? { limit: input.limit } : {}),
  });
  return rows.map(toUsageRowDto);
}

/**
 * Keyset page of usage rows: `(createdAt DESC, id DESC)`, at most `limit + 1` fetched from storage
 * so `nextCursor` is produced only from the last returned row when a continuation exists. The
 * caller passes the decoded position (`null` for the first page) and the codec plus the query
 * fingerprint (`llmUsageFingerprint`); a cursor from a different filter/view is refused by the
 * codec, never silently re-scoped. The summary is read separately and is always complete.
 */
export async function listUsagePage(
  storage: LlmStoragePort,
  input: LlmUsageListInput,
  page: { limit: number; position: LlmUsageCursorPosition | null },
  options: { codec: CursorCodec; fingerprint: string },
): Promise<CursorPage<LlmUsageRowDto>> {
  const filter = listFilterFor(input);
  const rows = await storage.listUsagePage(filter, {
    limit: page.limit,
    after: page.position ? { at: page.position[0], id: page.position[1] } : null,
  });
  const built = pageFromRows(rows, page.limit, (row) => [row.cursorCreatedAt, row.id] as const, {
    codec: options.codec,
    kind: LLM_USAGE_CURSOR_KIND,
    fingerprint: options.fingerprint,
  });
  return { items: built.items.map(toUsageRowDto), nextCursor: built.nextCursor };
}

export type { LlmUsageGroupBy, LlmUsageRecord };
