import { sql } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const evidenceRecords = pgTable(
  "evidence_records",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    type: text("type").notNull(),
    schemaVersion: integer("schema_version").notNull().default(1),
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    source: text("source").notNull(),
    occurredAt: timestamp("occurred_at").notNull(),
    recordedAt: timestamp("recorded_at").notNull().defaultNow(),
    correlationId: text("correlation_id"),
    causationId: text("causation_id"),
    idempotencyKey: text("idempotency_key"),
    integrityHash: text("integrity_hash"),
  },
  (table) => [
    /**
     * "The latest evidence in this org", with no type or subject filter (SRV-DO-10).
     *
     * `listRecords` always filters by org, filters type/subject only when the caller asks, and always orders by `recorded_at` desc with a limit. Without this index
     * that unfiltered case falls back to the org+type index (whose second column cannot be skipped) or a sort of every row in the org — measured with EXPLAIN below.
     */
    index("evidence_records_org_recorded_idx").on(table.orgId, table.recordedAt),
    index("evidence_records_org_type_recorded_idx").on(table.orgId, table.type, table.recordedAt),
    index("evidence_records_org_subject_idx").on(table.orgId, table.subjectType, table.subjectId),
    // Converted evidence list keysets: (org_id, optional filter, recorded_at DESC, id DESC).
    index("evidence_records_org_recorded_id_idx").on(
      table.orgId,
      table.recordedAt.desc(),
      table.id.desc(),
    ),
    index("evidence_records_org_type_recorded_id_idx").on(
      table.orgId,
      table.type,
      table.recordedAt.desc(),
      table.id.desc(),
    ),
    index("evidence_records_org_subject_recorded_id_idx").on(
      table.orgId,
      table.subjectType,
      table.subjectId,
      table.recordedAt.desc(),
      table.id.desc(),
    ),
    index("evidence_records_org_correlation_recorded_id_idx")
      .on(table.orgId, table.correlationId, table.recordedAt.desc(), table.id.desc())
      .where(sql`${table.correlationId} IS NOT NULL`),
    /**
     * "Everything that happened in this workflow."
     *
     * `subject_id` answers "everything about this aggregate"; `correlation_id` answers "everything in this
     * process", which is a different question — one order can be touched by several workflows, and one
     * workflow can span aggregates. Without this index that query is available in SQL but unindexed, which
     * is why a probe looking for an order's evidence by the wrong key found nothing and then had no cheap
     * way to ask the right question. Partial, because most rows carry no correlation id.
     */
    index("evidence_records_org_correlation_idx")
      .on(table.orgId, table.correlationId)
      .where(sql`${table.correlationId} IS NOT NULL`),
    uniqueIndex("evidence_records_org_type_idempotency_idx")
      .on(table.orgId, table.type, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
  ],
);

export const evidenceActivities = pgTable(
  "evidence_activities",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    type: text("type").notNull(),
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id"),
    inputRecordIds: jsonb("input_record_ids").$type<string[]>().notNull().default([]),
    outputRecordIds: jsonb("output_record_ids").$type<string[]>().notNull().default([]),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    occurredAt: timestamp("occurred_at").notNull(),
    recordedAt: timestamp("recorded_at").notNull().defaultNow(),
    correlationId: text("correlation_id"),
    causationId: text("causation_id"),
    idempotencyKey: text("idempotency_key"),
  },
  (table) => [
    index("evidence_activities_org_type_recorded_idx").on(
      table.orgId,
      table.type,
      table.recordedAt,
    ),
    uniqueIndex("evidence_activities_org_type_idempotency_idx")
      .on(table.orgId, table.type, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
  ],
);

export const evidenceLinks = pgTable(
  "evidence_links",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    fromId: uuid("from_id").notNull(),
    toId: uuid("to_id").notNull(),
    relation: text("relation").notNull(),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("evidence_links_org_from_idx").on(table.orgId, table.fromId),
    index("evidence_links_org_to_idx").on(table.orgId, table.toId),
    // Link history is keyed from either endpoint, newest first, with the row id tie-breaker.
    index("evidence_links_org_from_created_id_idx").on(
      table.orgId,
      table.fromId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    index("evidence_links_org_to_created_id_idx").on(
      table.orgId,
      table.toId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    uniqueIndex("evidence_links_org_edge_idx").on(
      table.orgId,
      table.fromId,
      table.toId,
      table.relation,
    ),
  ],
);

export const evidenceAuditEvents = pgTable(
  "evidence_audit_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    /**
     * Position in the org's hash chain, and the chain itself. Nullable because rows written before the
     * chain existed were backfilled when it was introduced; a null sequence means "not yet chained",
     * which verification must treat as a gap rather than silently skipping.
     */
    sequence: integer("sequence"),
    prevHash: text("prev_hash"),
    hash: text("hash"),
    action: text("action").notNull(),
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id"),
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    reason: text("reason"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    occurredAt: timestamp("occurred_at").notNull(),
    correlationId: text("correlation_id"),
    idempotencyKey: text("idempotency_key"),
    recordedAt: timestamp("recorded_at").notNull().defaultNow(),
  },
  (table) => [
    index("evidence_audit_org_subject_idx").on(table.orgId, table.subjectType, table.subjectId),
    index("evidence_audit_org_recorded_idx").on(table.orgId, table.recordedAt),
    // Per-org and cross-org audit keysets over (recorded_at DESC, id DESC).
    index("evidence_audit_org_recorded_id_idx").on(
      table.orgId,
      table.recordedAt.desc(),
      table.id.desc(),
    ),
    index("evidence_audit_org_subject_recorded_id_idx").on(
      table.orgId,
      table.subjectType,
      table.subjectId,
      table.recordedAt.desc(),
      table.id.desc(),
    ),
    index("evidence_audit_recorded_id_idx").on(table.recordedAt.desc(), table.id.desc()),
    index("evidence_audit_action_recorded_id_idx").on(
      table.action,
      table.recordedAt.desc(),
      table.id.desc(),
    ),
    index("evidence_audit_actor_recorded_id_idx").on(
      table.actorType,
      table.actorId,
      table.recordedAt.desc(),
      table.id.desc(),
    ),
    // Audit pages order by occurrence time (D-021): a late-written row must not invert lifecycle history.
    index("evidence_audit_org_occurred_id_idx").on(
      table.orgId,
      table.occurredAt.desc(),
      table.id.desc(),
    ),
    index("evidence_audit_org_subject_occurred_id_idx").on(
      table.orgId,
      table.subjectType,
      table.subjectId,
      table.occurredAt.desc(),
      table.id.desc(),
    ),
    index("evidence_audit_occurred_id_idx").on(table.occurredAt.desc(), table.id.desc()),
    index("evidence_audit_action_occurred_id_idx").on(
      table.action,
      table.occurredAt.desc(),
      table.id.desc(),
    ),
    index("evidence_audit_actor_occurred_id_idx").on(
      table.actorType,
      table.actorId,
      table.occurredAt.desc(),
      table.id.desc(),
    ),
    // The chain is read and verified in sequence order; this is also what makes the head lookup O(1).
    index("evidence_audit_org_sequence_idx").on(table.orgId, table.sequence),
    uniqueIndex("evidence_audit_org_action_idempotency_idx")
      .on(table.orgId, table.action, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
  ],
);
