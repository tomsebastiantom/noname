import type { CursorPage } from "@noname/contracts";
import type { AuditExecutor } from "../../kernel/audit/ports";
import type { EvidencePageQuery } from "./pagination";

export type EvidenceRecordInput = {
  orgId: string;
  type: string;
  schemaVersion?: number;
  subjectType: string;
  subjectId: string;
  data: Record<string, unknown>;
  source: string;
  occurredAt?: Date;
  correlationId?: string;
  causationId?: string;
  idempotencyKey?: string;
  integrityHash?: string;
};

export type EvidenceActivityInput = {
  orgId: string;
  type: string;
  actorType: "user" | "service" | "provider" | "system";
  actorId?: string;
  inputRecordIds?: string[];
  outputRecordIds?: string[];
  data?: Record<string, unknown>;
  occurredAt?: Date;
  correlationId?: string;
  causationId?: string;
  idempotencyKey?: string;
};

export type EvidenceLinkInput = {
  orgId: string;
  fromId: string;
  toId: string;
  relation: string;
  metadata?: Record<string, unknown>;
};

export type EvidenceAuditInput = {
  orgId: string;
  action: string;
  actorType: "user" | "service" | "provider" | "system";
  actorId?: string;
  subjectType: string;
  subjectId: string;
  reason?: string;
  metadata?: Record<string, unknown>;
  occurredAt?: Date;
  correlationId?: string;
  idempotencyKey?: string;
};

export type EvidenceRecord = EvidenceRecordInput & {
  id: string;
  recordedAt: Date;
};

export type EvidenceActivity = EvidenceActivityInput & {
  id: string;
  recordedAt: Date;
};

export type EvidenceLink = EvidenceLinkInput & {
  id: string;
  createdAt: Date;
};

export type EvidenceAuditEvent = EvidenceAuditInput & {
  id: string;
  recordedAt: Date;
  /** Position in the org's tamper-evident chain; null for rows written before the chain existed. */
  sequence?: number | null;
  prevHash?: string | null;
  hash?: string | null;
};

export type EvidenceAuditQuery = {
  /** Omit to query across every org — platform-only, never reachable from a tenant token. */
  orgId?: string;
  action?: string;
  /** Matches actions starting with this value (e.g. `platform.release.` for a tenant's release history). */
  actionPrefix?: string;
  actorType?: EvidenceAuditInput["actorType"];
  actorId?: string;
  subjectType?: string;
  subjectId?: string;
  /** Inclusive lower bound on `occurredAt` (the event time that orders audit pages). */
  from?: Date;
  /** Exclusive upper bound on `occurredAt`. */
  to?: Date;
  limit?: number;
};

export type EvidenceRecordQuery = {
  orgId: string;
  type?: string;
  subjectType?: string;
  subjectId?: string;
  /**
   * Everything recorded for one workflow/process. Distinct from `subjectId`: the subject is the aggregate
   * a record is about, the correlation is the process that produced it. Both are indexed.
   */
  correlationId?: string;
  /** Record types the caller's permission set excludes (applied as a store predicate). */
  excludeTypes?: string[];
  /** Subject types the caller's permission set excludes (applied as a store predicate). */
  excludeSubjectTypes?: string[];
};

/** Internal top-N read; bounded and not a pagination API. */
export type EvidenceListQuery = EvidenceRecordQuery & { limit?: number };

/** Tenant audit page filters. `excludeSubjectTypes` is the permission-derived row scope. */
export type EvidenceAuditListQuery = {
  subjectType?: string;
  subjectId?: string;
  excludeSubjectTypes?: string[];
};

/**
 * Record-link visibility: a link is visible only when neither endpoint is a protected record the
 * caller may not read. The exclusions are applied as store predicates before the page boundary.
 */
export type EvidenceLinkQuery = {
  excludeRecordTypes?: string[];
  excludeSubjectTypes?: string[];
};

export interface EvidenceService {
  appendRecord(input: EvidenceRecordInput): Promise<EvidenceRecord>;
  appendActivity(input: EvidenceActivityInput): Promise<EvidenceActivity>;
  link(input: EvidenceLinkInput): Promise<EvidenceLink>;
  audit(input: EvidenceAuditInput): Promise<EvidenceAuditEvent>;
  /** Write the audit row on the caller's transaction; state and audit commit or roll back together. */
  auditInTransaction(tx: AuditExecutor, input: EvidenceAuditInput): Promise<EvidenceAuditEvent>;
  /** Internal top-N read, bounded to the adapter's hard cap. Not a browser pagination API. */
  listRecords(query: EvidenceListQuery): Promise<EvidenceRecord[]>;
  listRecordsPage(
    query: EvidenceRecordQuery,
    page: EvidencePageQuery,
  ): Promise<CursorPage<EvidenceRecord>>;
  findRecord(orgId: string, recordId: string): Promise<EvidenceRecord | null>;
  /**
   * One cursor page of links touching the record (from or to), newest first
   * (`createdAt DESC, id DESC`). Endpoint visibility exclusions run in the store query so the
   * page is never shortened by dropping already-sliced rows in memory.
   */
  listLinksPage(
    orgId: string,
    recordId: string,
    query: EvidenceLinkQuery,
    page: EvidencePageQuery,
  ): Promise<CursorPage<EvidenceLink>>;
  /** Internal bounded top-N audit read (admin overview, previews, chain helpers). */
  listAudit(orgId: string, subjectType?: string, subjectId?: string): Promise<EvidenceAuditEvent[]>;
  listAuditPage(
    orgId: string,
    query: EvidenceAuditListQuery,
    page: EvidencePageQuery,
  ): Promise<CursorPage<EvidenceAuditEvent>>;
  /** Cross-org audit query. Only the platform audit surface may call this. */
  listAuditAcross(query: EvidenceAuditQuery): Promise<EvidenceAuditEvent[]>;
  /** Cursor page of the cross-org audit query, for the platform audit surface. */
  listAuditAcrossPage(
    query: EvidenceAuditQuery,
    page: EvidencePageQuery,
  ): Promise<CursorPage<EvidenceAuditEvent>>;
  /**
   * Audit rows for one org with `sequence > afterSequence`, ascending — the chain verifier pages forward from 1.
   * Rows written before the chain existed (no sequence) are excluded.
   */
  listAuditChainPage(
    orgId: string,
    afterSequence: number,
    limit: number,
  ): Promise<EvidenceAuditEvent[]>;
}
