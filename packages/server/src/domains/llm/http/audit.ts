import { noteSwallowed } from "../../../platform/swallowed";

/**
 * Audit shape for LLM mutations (RFC-LLM §9/§11: every provider, credential, policy, key
 * rotate/disable/revoke and model-refresh mutation is audited).
 *
 * The HTTP layer does not import the evidence domain — `llm` is a leaf domain and may not depend on
 * a sibling (enforced by `domains/llm/boundary.test.ts`). This type is structurally satisfiable by
 * `EvidenceAuditInput`; the composition root injects `evidence.service.audit` as the sink.
 */
export type LlmAuditEvent = {
  orgId: string;
  action: string;
  actorType: "user" | "service";
  actorId: string;
  subjectType: string;
  subjectId: string;
  reason?: string;
  metadata?: Record<string, unknown>;
};

/** The injected audit sink. Returns whatever the audit store returns; the route ignores it. */
export type LlmAuditSink = (event: LlmAuditEvent) => Promise<unknown>;

/**
 * Write one audit row. Most calls record a mutation that has already committed; the tenant model
 * preview and the platform provider-setup draft-key preview are read-only discoveries whose audit
 * rows are intentional (a draft key was sent to a provider endpoint).
 *
 * A failed audit write is reported through `noteSwallowed` (never silently dropped) and does not
 * turn an applied mutation into an error response: the row is already committed. This mirrors the
 * route-level audit pattern in `agent/http/routes/page-publish.ts` and `review.ts`; the evidence
 * writer owns its own transaction. Never pass a secret or a Vault path in `metadata`.
 */
export async function writeLlmAudit(audit: LlmAuditSink, event: LlmAuditEvent): Promise<void> {
  try {
    await audit(event);
  } catch (cause) {
    noteSwallowed("llm.http.audit", cause);
  }
}
