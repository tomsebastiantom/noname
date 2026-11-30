import { verifyAuditChain } from "./chain";
import type { EvidenceAuditEvent } from "./ports";

/**
 * Operational verification of the tamper-evident audit chain (SRV-DO-03).
 *
 * `verifyAuditChain` existed but nothing ran it, so the chain could only be checked by reading a test. A verifier
 * nobody runs is a promise, not a control.
 *
 * The walk starts at sequence 1 and pages forward. Starting at 1 is deliberate: an anchor taken from the slice's
 * own first row cannot detect a deleted front, because the row's `prevHash` is exactly what a deletion rewrites.
 */
export interface AuditChainVerifierDeps {
  /** Orgs to check; the caller decides the bound (one tick must not walk an unbounded tenant list). */
  listOrgIds(): Promise<string[]>;
  /** Audit rows for an org with `sequence > afterSequence`, **ascending**, at most `limit`. */
  listChainPage(orgId: string, afterSequence: number, limit: number): Promise<EvidenceAuditEvent[]>;
  onMismatch(failure: { orgId: string; brokenAtSequence: number; reason: string }): void;
}

export interface AuditChainVerificationSummary {
  orgsChecked: number;
  eventsChecked: number;
  failures: number;
  /** Orgs whose chain exceeded the per-run cap and were only partially verified. */
  truncatedOrgs: number;
}

const DEFAULT_PAGE_SIZE = 500;
const DEFAULT_MAX_EVENTS_PER_ORG = 20_000;

function asChainedRow(row: EvidenceAuditEvent) {
  if (row.sequence === null || row.sequence === undefined) return null;
  const prevHash = row.prevHash ?? null;
  const hash = row.hash;
  if (!hash) return null;
  return {
    orgId: row.orgId,
    action: row.action,
    actorType: row.actorType,
    actorId: row.actorId ?? null,
    subjectType: row.subjectType,
    subjectId: row.subjectId,
    reason: row.reason ?? null,
    metadata: (row.metadata ?? {}) as Record<string, unknown>,
    occurredAt: row.occurredAt ?? new Date(0),
    correlationId: row.correlationId ?? null,
    idempotencyKey: row.idempotencyKey ?? null,
    sequence: row.sequence,
    prevHash,
    hash,
  };
}

export async function verifyAuditChains(
  deps: AuditChainVerifierDeps,
  options: { pageSize?: number; maxEventsPerOrg?: number } = {},
): Promise<AuditChainVerificationSummary> {
  const pageSize = options.pageSize ?? DEFAULT_PAGE_SIZE;
  const maxEvents = options.maxEventsPerOrg ?? DEFAULT_MAX_EVENTS_PER_ORG;
  const orgIds = await deps.listOrgIds();

  let eventsChecked = 0;
  let failures = 0;
  let truncatedOrgs = 0;

  for (const orgId of orgIds) {
    let afterSequence = 0;
    let anchor: { sequence: number; hash: string } | null = null;
    let broken = false;

    while (true) {
      const page = await deps.listChainPage(orgId, afterSequence, pageSize);
      const chained = page.map(asChainedRow).filter((row) => row !== null);
      if (chained.length === 0) break;

      eventsChecked += chained.length;
      const result = verifyAuditChain(chained, anchor);
      if (!result.ok) {
        failures += 1;
        broken = true;
        deps.onMismatch({
          orgId,
          brokenAtSequence: result.brokenAtSequence ?? -1,
          reason: result.reason ?? "unknown",
        });
        break;
      }

      const last = chained[chained.length - 1]!;
      afterSequence = last.sequence;
      anchor = { sequence: last.sequence, hash: last.hash };

      if (page.length < pageSize) break;
      if (eventsChecked >= maxEvents) {
        truncatedOrgs += 1;
        break;
      }
    }

    if (broken) continue;
  }

  return { orgsChecked: orgIds.length, eventsChecked, failures, truncatedOrgs };
}
