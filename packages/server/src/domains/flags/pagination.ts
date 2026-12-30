import {
  type CursorCodec,
  InvalidCursorError,
  lazyCursorCodecFromEnv,
  pageCursorFingerprint,
} from "../../kernel/http/pagination";
import { normalizeFlagFilters } from "./filtering";
import type {
  EvaluationCursorPosition,
  EvaluationFilters,
  FlagCursorPosition,
  FlagFilters,
  FlagRevisionCursorPosition,
  FlagRevisionFilters,
} from "./ports";

/**
 * Cursor bindings for the flag collections.
 *
 * Flags are ordered by the tenant-unique `key` with the uuid as a stable tie-breaker. Evaluation
 * history is ordered newest first by `(evaluated_at, id)` and carries the exact microsecond literal
 * produced by Postgres, so rows inside the same millisecond still page deterministically.
 */
export const FLAG_LIST_CURSOR_KIND = "flags.list";
export const PUBLIC_FLAG_LIST_CURSOR_KIND = "flags.public";
export const FLAG_EVALUATIONS_CURSOR_KIND = "flags.evaluations";
export const FLAG_REVISIONS_CURSOR_KIND = "flags.revisions";
export const FLAG_LIST_SORT = "key:asc,id:asc";
export const FLAG_EVALUATION_SORT = "evaluatedAt:desc,id:desc";

const MICROSECOND_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function flagListFingerprint(filters: FlagFilters): string {
  const normalized = normalizeFlagFilters(filters);
  return pageCursorFingerprint({
    filters: {
      q: normalized.q ?? null,
      status: normalized.status ?? null,
      serving: normalized.serving ?? null,
      type: normalized.type ?? null,
      // An absent filter and an explicit `schemaId IS NULL` filter are different queries.
      schemaId:
        normalized.schemaId === undefined
          ? { any: true }
          : normalized.schemaId === null
            ? { isNull: true }
            : { eq: normalized.schemaId },
    },
    sort: FLAG_LIST_SORT,
  });
}

export function publicFlagListFingerprint(): string {
  return pageCursorFingerprint({ filters: { serving: true }, sort: FLAG_LIST_SORT });
}

export function flagEvaluationFingerprint(flagId: string, filters: EvaluationFilters): string {
  return pageCursorFingerprint({
    flagId,
    filters: {
      from: filters.from ? filters.from.toISOString() : null,
      to: filters.to ? filters.to.toISOString() : null,
      subjectKind: filters.subjectKind ?? null,
    },
    sort: FLAG_EVALUATION_SORT,
  });
}

export function flagRevisionFingerprint(flagId: string, filters: FlagRevisionFilters): string {
  return pageCursorFingerprint({
    flagId,
    filters: {
      from: filters.from ? filters.from.toISOString() : null,
      to: filters.to ? filters.to.toISOString() : null,
      actor: filters.actor ?? null,
      action: filters.action ?? null,
      changedField: filters.changedField ?? null,
    },
    sort: "revision:desc,id:desc",
  });
}

export function assertFlagCursorPosition(raw: readonly unknown[]): FlagCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    raw[0].length === 0 ||
    typeof raw[1] !== "string" ||
    !UUID_RE.test(raw[1])
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

export function assertEvaluationCursorPosition(raw: readonly unknown[]): EvaluationCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    !MICROSECOND_TIMESTAMP_RE.test(raw[0]) ||
    typeof raw[1] !== "string" ||
    !UUID_RE.test(raw[1])
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

export function assertRevisionCursorPosition(raw: readonly unknown[]): FlagRevisionCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "number" ||
    !Number.isInteger(raw[0]) ||
    raw[0] < 1 ||
    typeof raw[1] !== "string" ||
    !UUID_RE.test(raw[1])
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

/**
 * A fresh deployment codec for one flag consumer. Tests inject a fixed-key codec through the
 * service/route options; a missing/invalid deployment key is a named 500, never a hardcoded key.
 */
export function flagCursorCodec(): CursorCodec {
  return lazyCursorCodecFromEnv();
}
