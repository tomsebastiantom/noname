import { canonicalizeJson, sha256Hex } from "../../platform/utils/canonical-json";

/**
 * Tamper-evident audit chain.
 *
 * Every audit event carries its position in a per-org chain and a hash over its own content plus the previous
 * hash. Editing or deleting an event breaks every hash after it, so "the log was not quietly rewritten" stops
 * being a promise and becomes something a reader can check.
 *
 * What it does not do: stop someone with full database write access from recomputing the whole chain. Only an
 * external anchor (a digest held by the customer, or a transparency log) survives that. The chain makes
 * *casual* edits and deletions detectable at rest, which is the realistic threat from an operator or a bug.
 *
 * Pure functions live here so the rules are testable without Postgres; the adapter only serialises the write.
 */

export const AUDIT_CHAIN_DOMAIN = "noname/audit-event/v1\n";

export type AuditChainEntry = {
  orgId: string;
  action: string;
  actorType: string;
  actorId: string | null;
  subjectType: string;
  subjectId: string;
  reason: string | null;
  metadata: Record<string, unknown>;
  occurredAt: Date;
  correlationId: string | null;
  idempotencyKey: string | null;
};

export type AuditChainLink = {
  sequence: number;
  prevHash: string | null;
  hash: string;
};

export type AuditChainHead = { sequence: number; hash: string } | null;

export function auditEventHash(
  entry: AuditChainEntry,
  link: Pick<AuditChainLink, "sequence" | "prevHash">,
): string {
  return sha256Hex(
    AUDIT_CHAIN_DOMAIN +
      canonicalizeJson({
        orgId: entry.orgId,
        sequence: link.sequence,
        prevHash: link.prevHash,
        action: entry.action,
        actorType: entry.actorType,
        actorId: entry.actorId,
        subjectType: entry.subjectType,
        subjectId: entry.subjectId,
        reason: entry.reason,
        metadata: entry.metadata,
        occurredAt: entry.occurredAt.toISOString(),
        correlationId: entry.correlationId,
        idempotencyKey: entry.idempotencyKey,
      }),
  );
}

/** Position and hash for the next event in this org's chain. */
export function nextAuditLink(head: AuditChainHead, entry: AuditChainEntry): AuditChainLink {
  const sequence = (head?.sequence ?? 0) + 1;
  const prevHash = head?.hash ?? null;
  return { sequence, prevHash, hash: auditEventHash(entry, { sequence, prevHash }) };
}

export type ChainedAuditRow = AuditChainEntry & AuditChainLink;

export type ChainVerification =
  | { ok: true; length: number; head: string | null }
  | {
      ok: false;
      brokenAtSequence: number;
      reason: "sequence_gap" | "previous_hash_mismatch" | "hash_mismatch";
    };

/**
 * Verifies a contiguous slice of one org's chain, in order.
 *
 * `anchor` lets a caller verify a slice that starts mid-history: supply the `sequence`/`hash` of the event
 * immediately before the slice. Without an anchor the slice must start at sequence 1 — otherwise a detector
 * could be fooled by simply deleting the front of the log.
 */
export function verifyAuditChain(
  rows: readonly ChainedAuditRow[],
  anchor?: { sequence: number; hash: string } | null,
): ChainVerification {
  if (rows.length === 0) {
    return { ok: true, length: 0, head: anchor?.hash ?? null };
  }

  let expectedSequence = anchor ? anchor.sequence + 1 : 1;
  let expectedPrev = anchor?.hash ?? null;

  for (const row of rows) {
    if (row.sequence !== expectedSequence) {
      return { ok: false, brokenAtSequence: row.sequence, reason: "sequence_gap" };
    }
    if (row.prevHash !== expectedPrev) {
      return { ok: false, brokenAtSequence: row.sequence, reason: "previous_hash_mismatch" };
    }
    if (row.hash !== auditEventHash(row, row)) {
      return { ok: false, brokenAtSequence: row.sequence, reason: "hash_mismatch" };
    }
    expectedSequence += 1;
    expectedPrev = row.hash;
  }

  return { ok: true, length: rows.length, head: expectedPrev };
}
