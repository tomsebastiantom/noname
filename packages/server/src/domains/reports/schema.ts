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
 * A report export is an object with a row, a file and a lifetime (RFC-REPORTS-001 §4) — not a response.
 * The row keeps the resolved spec ("what was in that email"), the checksum and a pointer at the file.
 */
export const reportExports = pgTable(
  "report_exports",
  {
    id: uuid("id").primaryKey(),
    orgId: text("org_id").notNull(),
    /** Dataset key from the registry, e.g. `forms.submissions`. */
    dataset: text("dataset").notNull(),
    /** The resolved spec: dataset, filters, columns, and the absolute time range. */
    spec: jsonb("spec").notNull(),
    /**
     * ready | expired | deleted.
     *
     * A plain `text` column, so a lifecycle value costs no migration. `expired` is the withdrawal RFC §8 rule 3 needs:
     * the row and the object stay for the audit trail, the download path refuses it. Only `ready` is downloadable.
     */
    status: text("status").notNull().default("ready"),
    rowCount: integer("row_count").notNull().default(0),
    checksumSha256: text("checksum_sha256").notNull(),
    storageKey: text("storage_key").notNull(),
    createdBy: text("created_by").notNull(),
    /** A retried workflow step returns the existing row instead of a second file. */
    idempotencyKey: text("idempotency_key"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    /** Nullable and the only coupling to the runner: nothing in reports reads workflows. */
    workflowRunId: text("workflow_run_id"),
  },
  (t) => [
    index("report_exports_org_created").on(t.orgId, t.createdAt),
    uniqueIndex("report_exports_org_idempotency")
      .on(t.orgId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
  ],
);

/** Every download is logged, because the link is ours and revocation needs evidence (RFC-REPORTS-001 §7.3). */
export const reportExportDownloads = pgTable(
  "report_export_downloads",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    exportId: uuid("export_id").notNull(),
    /** Null for a signed link: the visitor is anonymous. */
    downloadedBy: text("downloaded_by"),
    ipHash: text("ip_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("report_export_downloads_export").on(t.exportId, t.createdAt)],
);
