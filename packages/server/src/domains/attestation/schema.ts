import { sql } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const releaseAttestationKind = pgEnum("release_attestation_kind", ["build", "approval"]);

/**
 * Release attestations — the immutable record that a release existed, what it contained, and who
 * approved it. See docs/2026-11-20/INTEGRITY-RECORD-DESIGN.md.
 *
 * Two deliberate choices:
 *
 * 1. **No foreign key to `releases`.** Retention prunes releases; the record of what was released must
 *    outlive the artifacts, or an operator's evidence disappears exactly when it is needed. `release_id`
 *    is kept as a plain uuid and denormalised fields carry what the record needs.
 *
 * 2. **`previous_digest` chains rows per org.** A signed row proves one release; the chain is what makes
 *    a *deleted* release detectable. Sequence numbers are assigned under an advisory lock (see the
 *    Postgres adapter) so the chain cannot fork.
 */
export const releaseAttestations = pgTable(
  "release_attestations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    releaseId: uuid("release_id").notNull(),
    kind: releaseAttestationKind("kind").notNull(),
    /** 1-based position in this org's chain. */
    sequence: integer("sequence").notNull(),
    /** The in-toto statement, stored as the exact object that was digested. */
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    /** SHA-256 over canonical JSON of `payload`, domain-separated by kind. */
    payloadDigest: text("payload_digest").notNull(),
    previousDigest: text("previous_digest"),
    /** For approvals: the build digest this approval binds to. Null for builds. */
    subjectOfDigest: text("subject_of_digest"),
    verdictStatus: text("verdict_status"),
    verdictRunId: text("verdict_run_id"),
    checksVersion: text("checks_version"),
    actorId: text("actor_id").notNull(),
    /** DSSE signature over the canonical payload bytes (base64). Null when signing is not configured. */
    signature: text("signature"),
    signingKeyId: text("signing_key_id"),
    /** SPKI DER, base64. Public by definition, stored so the export needs no Vault round-trip. */
    signingPublicKey: text("signing_public_key"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("release_attestations_org_sequence_uq").on(table.orgId, table.sequence),
    // One build attestation per release: a second one would mean two different "what shipped" answers.
    uniqueIndex("release_attestations_one_build_uq")
      .on(table.orgId, table.releaseId)
      .where(sql`${table.kind} = 'build'`),
    index("release_attestations_org_release_idx").on(table.orgId, table.releaseId),
    index("release_attestations_org_created_idx").on(table.orgId, table.createdAt),
  ],
);
