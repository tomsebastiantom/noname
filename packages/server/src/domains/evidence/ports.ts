import type { AuditExecutor } from "../../kernel/audit/ports";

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
  /** Inclusive lower bound on `recordedAt`. */
  from?: Date;
  /** Exclusive upper bound on `recordedAt`. */
  to?: Date;
  limit?: number;
};

export type EvidenceListQuery = {
  orgId: string;
  type?: string;
  subjectType?: string;
  subjectId?: string;
  /**
   * Everything recorded for one workflow/process. Distinct from `subjectId`: the subject is the aggregate
   * a record is about, the correlation is the process that produced it. Both are indexed.
   */
  correlationId?: string;
  limit?: number;
  cursor?: string;
};

export interface EvidenceService {
  appendRecord(input: EvidenceRecordInput): Promise<EvidenceRecord>;
  appendActivity(input: EvidenceActivityInput): Promise<EvidenceActivity>;
  link(input: EvidenceLinkInput): Promise<EvidenceLink>;
  audit(input: EvidenceAuditInput): Promise<EvidenceAuditEvent>;
  /**
   * Write the audit row on the caller's transaction. Optional on the port so structural fakes stay valid; the
   * Postgres evidence adapter implements it and the shared audit writer refuses a Tier 1 write without it.
   */
  auditInTransaction?(tx: AuditExecutor, input: EvidenceAuditInput): Promise<EvidenceAuditEvent>;
  listRecords(query: EvidenceListQuery): Promise<EvidenceRecord[]>;
  findRecord(orgId: string, recordId: string): Promise<EvidenceRecord | null>;
  listLinks(orgId: string, recordId: string): Promise<EvidenceLink[]>;
  listAudit(orgId: string, subjectType?: string, subjectId?: string): Promise<EvidenceAuditEvent[]>;
  /** Cross-org audit query. Only the platform audit surface may call this. */
  listAuditAcross(query: EvidenceAuditQuery): Promise<EvidenceAuditEvent[]>;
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
