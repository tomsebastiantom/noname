import type { AuditEvent, AuditWriter } from "../../kernel/audit/ports";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";
import type { EvidenceAuditInput, EvidenceService } from "./ports";

/** Map the platform audit envelope onto the evidence row shape without a schema migration. */
export function toEvidenceAuditInput(event: AuditEvent): EvidenceAuditInput {
  return {
    orgId: event.orgId,
    action: event.action,
    actorType: event.actor.type,
    actorId: event.actor.id,
    subjectType: event.subject.type,
    subjectId: event.subject.id,
    ...(event.reason ? { reason: event.reason } : {}),
    metadata: {
      ...(event.before ? { before: event.before } : {}),
      ...(event.after ? { after: event.after } : {}),
      ...(event.outcome ? { outcome: event.outcome } : {}),
    },
    ...(event.occurredAt ? { occurredAt: event.occurredAt } : {}),
    ...(event.correlationId ? { correlationId: event.correlationId } : {}),
    ...(event.idempotencyKey ? { idempotencyKey: event.idempotencyKey } : {}),
  };
}

/**
 * The shared audit writer over the evidence chain.
 *
 * `auditInTransaction` is the Tier 1 path: the caller's state transaction includes this insert, so state and audit
 * commit or roll back together. `audit` is the own-transaction path for state that already committed.
 */
export function createEvidenceAuditWriter(evidence: EvidenceService): AuditWriter {
  return {
    async audit(event) {
      await evidence.audit(toEvidenceAuditInput(event));
    },
    async auditInTransaction(tx, event) {
      if (!evidence.auditInTransaction) {
        throw new ServiceUnavailableError(
          "The audit sink cannot join a transaction; refusing an atomic audit write.",
        );
      }
      await evidence.auditInTransaction(tx, toEvidenceAuditInput(event));
    },
  };
}

/**
 * Late-bound writer for composition roots where auth is constructed before the evidence domain is mounted.
 * The returned writer resolves the evidence service on each call; it never caches a stale/null sink.
 */
export function createLateBoundAuditWriter(
  getEvidence: () => EvidenceService | undefined,
): AuditWriter {
  const requireEvidence = (): EvidenceService => {
    const evidence = getEvidence();
    if (!evidence) {
      throw new ServiceUnavailableError("The audit sink is not mounted; refusing an audit write.");
    }
    return evidence;
  };
  return {
    async audit(event) {
      await requireEvidence().audit(toEvidenceAuditInput(event));
    },
    async auditInTransaction(tx, event) {
      const evidence = requireEvidence();
      if (!evidence.auditInTransaction) {
        throw new ServiceUnavailableError(
          "The audit sink cannot join a transaction; refusing an atomic audit write.",
        );
      }
      await evidence.auditInTransaction(tx, toEvidenceAuditInput(event));
    },
  };
}
