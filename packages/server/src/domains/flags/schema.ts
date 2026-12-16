import {
  index,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const flagType = pgEnum("flag_type", ["boolean", "multivariate", "percentage"]);
export const flagStatus = pgEnum("flag_status", ["active", "inactive", "archived"]);

export const flags = pgTable(
  "flags",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    key: text("key").notNull(),
    type: flagType("type").notNull(),
    description: text("description").notNull().default(""),
    defaultValue: jsonb("default_value").notNull(),
    targeting: jsonb("targeting").notNull().default([]),
    status: flagStatus("status").notNull().default("active"),
    schemaId: uuid("schema_id"),
    variantId: uuid("variant_id"),
    created_at: timestamp("created_at").notNull().defaultNow(),
    updated_at: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    tenantKey: uniqueIndex("flags_tenant_key").on(t.orgId, t.key),
    tenantStatus: index("flags_tenant_status").on(t.orgId, t.status),
    tenantSchema: index("flags_tenant_schema").on(t.orgId, t.schemaId),
    // Flag admin/public active-filter keyset: key ASC, id ASC (status is optional).
    statusKeyId: index("flags_org_status_key_id_idx").on(t.orgId, t.status, t.key, t.id),
  }),
);

export const flagEvaluations = pgTable(
  "flag_evaluations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    flagId: uuid("flag_id").notNull(),
    orgId: text("org_id").notNull(),
    /** Archived legacy value: retained for existing rows, never read by active APIs or new writes. */
    legacyContextHash: text("context_hash"),
    /** Null for retained pre-migration history whose subject cannot be determined. */
    subjectKind: text("subject_kind"),
    value: jsonb("value").notNull(),
    matchedRule: jsonb("matched_rule"),
    reason: text("reason").notNull(),
    schemaId: uuid("schema_id"),
    variantId: uuid("variant_id"),
    evaluated_at: timestamp("evaluated_at").notNull().defaultNow(),
  },
  (t) => ({
    flagTime: index("flag_evals_flag_time").on(t.flagId, t.evaluated_at),
    // Evaluation history keyset: newest first with the id tie-breaker.
    flagTimeId: index("flag_evals_flag_time_id_idx").on(
      t.flagId,
      t.evaluated_at.desc(),
      t.id.desc(),
    ),
    subjectTime: index("flag_evals_subject_time").on(t.orgId, t.subjectKind, t.evaluated_at),
    /**
     * Retention sweeps delete by age alone (`evaluated_at < cutoff`). The two indexes above lead with
     * `flag_id` and `org_id`, so neither can serve that predicate — without this, each sweep would
     * sequentially scan the whole table, and this table is the reason a sweep is needed at all.
     */
    evaluatedAt: index("flag_evals_evaluated_at").on(t.evaluated_at),
  }),
);
