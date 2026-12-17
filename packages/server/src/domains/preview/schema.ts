import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * Per-section comments on a changeset (PREVIEW-IMPLEMENTATION-PLAN P4).
 *
 * **Why a table and not a `documents` row.** The preview *share* is a document row because it is a
 * handful of singleton records with no ordering or volume, and the documents table advertises exactly that
 * ("adding a type = one row + one handler; NO migration"). A comment thread is the opposite shape: many
 * rows per changeset, read in order for one page, filtered by anchor and resolved state, and appended at a
 * rate a polymorphic content table must not absorb. The repo's own precedent for that shape is
 * `document_ops` and `evidence_records` — dedicated tables with their own indexes. So comments get one.
 *
 * **The anchor is a changeset plus an element, not a document id.** A preview publish upserts the preview
 * row in place and a new changeset creates new row ids, so a document id would dangle on the first
 * republish. `(snapshot_id, element_id)` is the stable pair; `element_path` is the human-readable location
 * captured at write time so an orphan can still say where the thread used to be.
 */
export const previewComments = pgTable(
  "preview_comments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    /** The changeset (`content_snapshots.id`) the comment was written against. */
    snapshotId: uuid("snapshot_id").notNull(),
    /** `layout` template name, so a thread is read per page rather than per tenant. */
    pageKey: text("page_key").notNull(),
    /** json-render element key; null for a changeset-level note. */
    elementId: text("element_id"),
    /** Last known human-readable location ("Header › CTA"), kept for the orphan list. */
    elementPath: text("element_path"),
    locale: text("locale"),
    body: text("body").notNull(),
    /** `member` (a signed-in agency user) or `reviewer` (a live review share). */
    authorKind: text("author_kind").notNull(),
    /** A user id for a member; `share:<shareId>` for a reviewer. Never accepted from the request body. */
    authorId: text("author_id").notNull(),
    /** Set when the author is a reviewer, so revoking a link can be reported against its thread. */
    shareId: text("share_id"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: text("resolved_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // "the thread for this page", newest-first within a changeset.
    index("preview_comments_org_page_idx").on(t.orgId, t.pageKey, t.createdAt),
    // Thread keyset page: `(org_id, page_key, created_at, id)` — the id tie makes the ascending
    // `createdAt, id` order total and matches the cursor the route emits.
    index("preview_comments_org_page_created_id_idx").on(t.orgId, t.pageKey, t.createdAt, t.id),
    // "every comment in this changeset" — the trace's counts and the reviewer page.
    index("preview_comments_org_snapshot_idx").on(t.orgId, t.snapshotId, t.createdAt),
    // "comments anchored to this element" — resolving, and the editor's per-section badge.
    index("preview_comments_org_element_idx").on(t.orgId, t.snapshotId, t.elementId),
  ],
);
