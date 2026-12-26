import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  pageCursorFingerprint,
} from "../../kernel/http/pagination";

/**
 * Cursor bindings and decoded-position validation for evidence/audit collection pages.
 *
 * Record/link lists are ordered `recordedAt DESC, id DESC`; audit lists use the event's occurrence
 * time (`occurredAt DESC, id DESC`) so a late-written row cannot invert lifecycle order. The
 * position is `[exact microsecond timestamp literal, uuid]`. Permission-derived exclusions
 * (record/subject types the caller may not read) are applied by the store query *before* the page
 * boundary; they are authorization, not user filters, so they do not change the cursor binding.
 */
export type EvidenceCursorPosition = readonly [at: string, id: string];

export interface EvidencePageQuery {
  limit: number;
  position: EvidenceCursorPosition | null;
}

export const EVIDENCE_RECORDS_CURSOR_KIND = "evidence.records";
export const EVIDENCE_AUDIT_CURSOR_KIND = "evidence.audit";
export const PLATFORM_AUDIT_CURSOR_KIND = "platform.audit";
export const EVIDENCE_LINKS_CURSOR_KIND = "evidence.links";
export const EVIDENCE_LIST_SORT = "recordedAt:desc,id:desc";
export const EVIDENCE_AUDIT_SORT = "occurredAt:desc,id:desc";
export const EVIDENCE_LINK_SORT = "createdAt:desc,id:desc";

export interface EvidenceRecordListFilter {
  type?: string;
  subjectType?: string;
  subjectId?: string;
  correlationId?: string;
}

export function evidenceRecordsFingerprint(filter: EvidenceRecordListFilter): string {
  return pageCursorFingerprint({
    filters: {
      type: filter.type ?? null,
      subjectType: filter.subjectType ?? null,
      subjectId: filter.subjectId ?? null,
      correlationId: filter.correlationId ?? null,
    },
    sort: EVIDENCE_LIST_SORT,
  });
}

export interface EvidenceAuditListFilter {
  subjectType?: string;
  subjectId?: string;
}

export function evidenceAuditFingerprint(filter: EvidenceAuditListFilter): string {
  return pageCursorFingerprint({
    filters: {
      subjectType: filter.subjectType ?? null,
      subjectId: filter.subjectId ?? null,
    },
    sort: EVIDENCE_AUDIT_SORT,
  });
}

/** A record's links are always scoped to that record, so a cursor from another record is refused. */
export function evidenceLinksFingerprint(recordId: string): string {
  return pageCursorFingerprint({
    filters: { recordId },
    sort: EVIDENCE_LINK_SORT,
  });
}

export interface PlatformAuditListFilter {
  orgId?: string;
  action?: string;
  actionPrefix?: string;
  actorType?: string;
  actorId?: string;
  subjectType?: string;
  subjectId?: string;
  from?: Date;
  to?: Date;
}

export function platformAuditFingerprint(filter: PlatformAuditListFilter): string {
  return pageCursorFingerprint({
    filters: {
      orgId: filter.orgId ?? null,
      action: filter.action ?? null,
      actionPrefix: filter.actionPrefix ?? null,
      actorType: filter.actorType ?? null,
      actorId: filter.actorId ?? null,
      subjectType: filter.subjectType ?? null,
      subjectId: filter.subjectId ?? null,
      from: filter.from ? filter.from.toISOString() : null,
      to: filter.to ? filter.to.toISOString() : null,
    },
    sort: EVIDENCE_AUDIT_SORT,
  });
}

const TIMESTAMP_CURSOR_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Validate the decoded `[timestampLiteral, uuid]` position tuple owned by the evidence lists. */
export function assertEvidenceCursorPosition(raw: readonly unknown[]): EvidenceCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    !TIMESTAMP_CURSOR_RE.test(raw[0]) ||
    typeof raw[1] !== "string" ||
    !UUID_SHAPE.test(raw[1])
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

/**
 * The deployment codec for evidence cursors. Each call returns a fresh env-configured codec; missing
 * or invalid `PAGINATION_CURSOR_KEYS` throws (no hardcoded key); tests inject a fixed-key codec.
 */
export function evidenceCursorCodec(): CursorCodec {
  return cursorCodecFromEnv();
}
