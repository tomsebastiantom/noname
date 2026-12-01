import { canonicalizeJson, sha256Hex } from "../../platform/utils/canonical-json";
import type { EvidenceRecordInput } from "./ports";

/**
 * Domain separator, so a record digest can never be confused with an audit-chain digest even if their bytes
 * coincide.
 */
const RECORD_DOMAIN = "noname/evidence-record/v1\n";

/**
 * The digest of an evidence record's own content.
 *
 * `integrity_hash` was declared on the table and the input type and never computed, so a stored record could
 * not be checked for tampering at all. The digest covers the fields that define the record; the row id and
 * timestamps assigned by the database are deliberately excluded (they do not exist at write time for the
 * caller, and the chain covers ordering separately).
 */
export function evidenceRecordIntegrityHash(
  input: Pick<
    EvidenceRecordInput,
    | "orgId"
    | "type"
    | "schemaVersion"
    | "subjectType"
    | "subjectId"
    | "data"
    | "source"
    | "occurredAt"
    | "correlationId"
    | "causationId"
    | "idempotencyKey"
  >,
): string {
  return sha256Hex(
    RECORD_DOMAIN +
      canonicalizeJson({
        // Coalesced: the digest must be total over the stored shape, including partially-filled callers.
        orgId: input.orgId ?? "",
        type: input.type ?? "",
        schemaVersion: input.schemaVersion ?? 1,
        subjectType: input.subjectType ?? "",
        subjectId: input.subjectId ?? "",
        data: input.data ?? {},
        source: input.source ?? "",
        occurredAt: (input.occurredAt ?? new Date(0)).toISOString(),
        correlationId: input.correlationId ?? null,
        causationId: input.causationId ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
      }),
  );
}

/** True when a stored record still matches its digest. */
export function evidenceRecordMatches(
  input: Parameters<typeof evidenceRecordIntegrityHash>[0],
  storedHash: string | null | undefined,
): boolean {
  if (!storedHash) return false;
  return evidenceRecordIntegrityHash(input) === storedHash;
}
