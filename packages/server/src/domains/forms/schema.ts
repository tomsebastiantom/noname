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

/**
 * Submissions are a table, not documents (RFC-FORM-001 §4).
 *
 * Forms are edited by humans and want version history + per-field audit — the `documents` shape. Submissions are the
 * opposite: append-only, anonymous, range-read by (org, form, time), and purged by retention. Putting a time series
 * in an edit-history table pays the edit machinery per response and then fights it at purge time.
 *
 * `form_version` is the revision the respondent actually saw. It is mandatory, and it is why a submission stays
 * interpretable after the operator edits the form: the field contract is resolved from the frozen `form_version`
 * document (`documents` type `form_version`, segment `r{revision}`), never from the current form.
 *
 * `client_key` is the *semantic* idempotency key (one browser session, one submit). It is deliberately distinct from
 * the capability's transport `Idempotency-Key`: the first protects a retried HTTP request, the second stops a
 * re-rendered form from posting twice.
 */
export const formSubmissions = pgTable(
  "form_submissions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    formId: uuid("form_id").notNull(),
    formVersion: integer("form_version").notNull(),
    /** submitted | partial | spam | deleted */
    status: text("status").notNull().default("submitted"),
    /** Validated field values, keyed by the form's field keys. Control keys (`__…`) never reach this column. */
    data: jsonb("data").$type<Record<string, unknown>>().notNull(),
    /** page, locale, utm, referrer, sessionId, ipHash, userAgentHash — attribution, never identity. */
    meta: jsonb("meta").$type<Record<string, unknown>>().default({}).notNull(),
    consentAt: timestamp("consent_at"),
    consentVersion: text("consent_version"),
    clientKey: text("client_key"),
    /** Reserved for lineage of imported/migrated rows; a partial completing is the same row. */
    parentSubmissionId: uuid("parent_submission_id"),
    /** Null means "use the tenant default". A purge is `WHERE retention_until < now()`, not a bespoke job. */
    retentionUntil: timestamp("retention_until"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    deletedAt: timestamp("deleted_at"),
  },
  (table) => [
    // One visitor, one submit. Partial (client_key IS NOT NULL) so imported rows without a key stay insertable.
    uniqueIndex("form_submissions_client_key")
      .on(table.orgId, table.formId, table.clientKey)
      .where(sql`${table.clientKey} IS NOT NULL`),
    index("form_submissions_form_time").on(table.orgId, table.formId, table.createdAt),
    index("form_submissions_org_time").on(table.orgId, table.createdAt),
    index("form_submissions_retention").on(table.retentionUntil),
  ],
);

export type FormSubmissionRow = typeof formSubmissions.$inferSelect;
export type NewFormSubmissionRow = typeof formSubmissions.$inferInsert;
