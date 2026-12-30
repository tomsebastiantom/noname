import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  lazyCursorCodecFromEnv,
  pageCursorFingerprint,
} from "../../kernel/http/pagination";

export type ErrorIssueCursorPosition = readonly [lastSeen: string, issueId: string];

export const OBSERVABILITY_ERROR_ISSUES_CURSOR_KIND = "observability.errorIssues";
const ERROR_ISSUES_SORT = "lastSeen:desc,issueId:asc";

function isoOrNull(value: Date | undefined): string | null {
  return value ? value.toISOString() : null;
}

/** Fingerprint of every issue-list filter and the fixed total order; never limit/cursor. */
export function errorIssuesFingerprint(filters: {
  orgId?: string | null;
  from?: Date | null;
  to?: Date | null;
  q?: string | null;
  type?: string | null;
  route?: string | null;
  status?: string | null;
  release?: string | null;
  service?: string | null;
}): string {
  return pageCursorFingerprint({
    filters: {
      orgId: filters.orgId ?? null,
      from: isoOrNull(filters.from ?? undefined),
      to: isoOrNull(filters.to ?? undefined),
      q: filters.q ?? null,
      type: filters.type ?? null,
      route: filters.route ?? null,
      status: filters.status ?? null,
      release: filters.release ?? null,
      service: filters.service ?? null,
    },
    sort: ERROR_ISSUES_SORT,
  });
}

const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

function isCursorTimestamp(value: unknown): value is string {
  return (
    typeof value === "string" && TIMESTAMP_RE.test(value) && Number.isFinite(Date.parse(value))
  );
}

export function assertErrorIssueCursorPosition(raw: readonly unknown[]): ErrorIssueCursorPosition {
  if (
    raw.length !== 2 ||
    !isCursorTimestamp(raw[0]) ||
    typeof raw[1] !== "string" ||
    raw[1].length === 0 ||
    raw[1].length > 128
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

export function observabilityCursorCodec(): CursorCodec {
  return cursorCodecFromEnv();
}

export function lazyObservabilityCursorCodec(): CursorCodec {
  return lazyCursorCodecFromEnv();
}
