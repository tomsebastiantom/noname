import type { Database } from "../../drizzle";

/** The transaction handle a state write can hand to the audit writer. */
export type AuditExecutor = Parameters<Parameters<Database["transaction"]>[0]>[0];

export type AuditActorType = "user" | "service" | "provider" | "system";

/**
 * The canonical admin/security audit event (RFC — shared audit primitive).
 *
 * `before`/`after` are the minimal facts needed to explain the change; no secrets or raw media. The evidence
 * adapter stores them under `metadata.before` / `metadata.after`, so the existing audit table and hash chain do not
 * need a migration.
 */
export interface AuditEvent {
  orgId: string;
  action: string;
  actor: { type: AuditActorType; id: string };
  subject: { type: string; id: string };
  outcome?: "success" | "refused";
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  reason?: string;
  occurredAt?: Date;
  correlationId?: string;
  idempotencyKey?: string;
}

/**
 * The platform audit seam.
 *
 * `auditInTransaction` is the important one: a Tier 1 admin/privacy change writes its audit row on the same
 * connection as the state change, so the two commit or roll back together. `audit` is for callers whose state is
 * already committed or has no transaction.
 *
 * This is deliberately not an outbox. Audit is a local record; outbox is for integration events.
 */
export interface AuditWriter {
  audit(event: AuditEvent): Promise<void>;
  auditInTransaction(tx: AuditExecutor, event: AuditEvent): Promise<void>;
}
