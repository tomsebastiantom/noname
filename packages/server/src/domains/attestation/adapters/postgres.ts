import { and, desc, eq, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { StorageError } from "../../../kernel/errors/domain-error";
import { translatePostgresError } from "../../../kernel/errors/postgres-errors";
import type {
  AttestationKind,
  NewReleaseAttestation,
  ReleaseAttestationRecord,
  ReleaseAttestationStore,
} from "../ports";
import { releaseAttestations } from "../schema";

function mapRow(row: typeof releaseAttestations.$inferSelect): ReleaseAttestationRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    releaseId: row.releaseId,
    kind: row.kind as AttestationKind,
    sequence: row.sequence,
    payload: row.payload,
    payloadDigest: row.payloadDigest,
    previousDigest: row.previousDigest,
    subjectOfDigest: row.subjectOfDigest,
    verdictStatus: row.verdictStatus,
    verdictRunId: row.verdictRunId,
    checksVersion: row.checksVersion,
    actorId: row.actorId,
    signature: row.signature,
    signingKeyId: row.signingKeyId,
    signingPublicKey: row.signingPublicKey,
    createdAt: row.createdAt,
  };
}

export function createReleaseAttestationPostgresStore(db: Database): ReleaseAttestationStore {
  return {
    async findLatest(orgId) {
      const [row] = await db
        .select()
        .from(releaseAttestations)
        .where(eq(releaseAttestations.orgId, orgId))
        .orderBy(desc(releaseAttestations.sequence))
        .limit(1);
      return row ? mapRow(row) : null;
    },

    async findByReleaseAndKind(orgId, releaseId, kind) {
      const [row] = await db
        .select()
        .from(releaseAttestations)
        .where(
          and(
            eq(releaseAttestations.orgId, orgId),
            eq(releaseAttestations.releaseId, releaseId),
            eq(releaseAttestations.kind, kind),
          ),
        )
        .limit(1);
      return row ? mapRow(row) : null;
    },

    async listByRelease(orgId, releaseId) {
      const rows = await db
        .select()
        .from(releaseAttestations)
        .where(
          and(eq(releaseAttestations.orgId, orgId), eq(releaseAttestations.releaseId, releaseId)),
        )
        .orderBy(releaseAttestations.sequence);
      return rows.map(mapRow);
    },

    /**
     * Serialise the chain per org with a transaction-scoped advisory lock.
     *
     * `hashtext` gives a 32-bit key, which is what `pg_advisory_xact_lock(int)` takes; collisions
     * between different orgs only cost contention (two chains briefly serialise), never correctness.
     * The lock is released when the transaction ends, so the read of the chain head and the insert of
     * the next row cannot interleave with another writer.
     */
    async appendChained(
      orgId,
      build: (previous: ReleaseAttestationRecord | null) => Promise<NewReleaseAttestation>,
    ) {
      return db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${orgId}))`);

        const [head] = await tx
          .select()
          .from(releaseAttestations)
          .where(eq(releaseAttestations.orgId, orgId))
          .orderBy(desc(releaseAttestations.sequence))
          .limit(1);

        const previous = head ? mapRow(head) : null;
        const next = await build(previous);

        const [inserted] = await tx
          .insert(releaseAttestations)
          .values({
            orgId: next.orgId,
            releaseId: next.releaseId,
            kind: next.kind,
            sequence: next.sequence,
            payload: next.payload,
            payloadDigest: next.payloadDigest,
            previousDigest: next.previousDigest,
            subjectOfDigest: next.subjectOfDigest,
            verdictStatus: next.verdictStatus,
            verdictRunId: next.verdictRunId,
            checksVersion: next.checksVersion,
            actorId: next.actorId,
            signature: next.signature,
            signingKeyId: next.signingKeyId,
            signingPublicKey: next.signingPublicKey,
            createdAt: next.createdAt,
          })
          .returning()
          // The unique (orgId, sequence) index is the last line of defence behind the advisory lock.
          .catch((error: unknown) => {
            throw translatePostgresError(error, { orgId });
          });

        if (!inserted) {
          throw new StorageError(`release attestation insert returned no row for org ${orgId}`, {
            table: "release_attestations",
          });
        }
        return mapRow(inserted);
      });
    },
  };
}
