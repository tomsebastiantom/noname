import { ServiceUnavailableError } from "../../kernel/errors/domain-error";
import type { EvidenceService } from "../evidence/ports";

/**
 * What the auth routes can say about an audit event. Actor/subject attribution is explicit for human lifecycle
 * writes and omitted by token issuance, whose sink defaults are `service` / `platform.token`.
 */
export interface AuthAuditInput {
  orgId: string;
  action: string;
  actorId: string;
  subjectId: string;
  actorType?: "user" | "service" | "provider" | "system";
  subjectType?: string;
  metadata?: Record<string, unknown>;
  occurredAt?: Date;
  idempotencyKey?: string;
}

export type AuthAuditSink = (input: AuthAuditInput) => Promise<void>;

function auditWith(evidence: Pick<EvidenceService, "audit">): AuthAuditSink {
  return async (input) => {
    await evidence.audit({
      orgId: input.orgId,
      action: input.action,
      actorType: input.actorType ?? "service",
      actorId: input.actorId,
      subjectType: input.subjectType ?? "platform.token",
      subjectId: input.subjectId,
      ...(input.metadata ? { metadata: input.metadata } : {}),
      ...(input.occurredAt ? { occurredAt: input.occurredAt } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    });
  };
}

/**
 * The auth domain's audit sink, extracted from the composition root so the default attribution is tested rather than
 * only visible in bootstrap. Token issuance omits actor/subject types and therefore records `service` acting on
 * `platform.token`; lifecycle rows name a human acting on a human and keep those explicit.
 */
export function authAuditSink(evidence: Pick<EvidenceService, "audit">): AuthAuditSink {
  return auditWith(evidence);
}

/**
 * Late-bound form for bootstrap, where the evidence domain is mounted after the auth routes are constructed. The
 * sink resolves the service on each call and never caches an earlier null.
 */
export function lateBoundAuthAuditSink(
  getEvidence: () => Pick<EvidenceService, "audit"> | undefined,
): AuthAuditSink {
  return async (input) => {
    const evidence = getEvidence();
    if (!evidence) {
      throw new ServiceUnavailableError("The audit sink is not mounted; refusing an audit write.");
    }
    await auditWith(evidence)(input);
  };
}
