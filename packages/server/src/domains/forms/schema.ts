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
 * in an edit-history table pays the edit mechanism per response and then fights it at purge time.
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
    /**
     * Money as a **reference** (RFC-FORM-003 §3.3 / D2): a checkout the server created through `commerce.checkout`,
     * the amount it computed from the frozen price table, and the state the provider's webhook settled. No card
     * data, no second gateway, no amount accepted from a request.
     */
    paymentProvider: text("payment_provider"),
    paymentCheckoutId: text("payment_checkout_id"),
    paymentAmountMinor: integer("payment_amount_minor"),
    paymentCurrency: text("payment_currency"),
    /** awaiting_payment | paid | failed | refunded */
    paymentState: text("payment_state"),
    /** Where the visitor was told to pay. Kept so a retried submit can send them back instead of a dead end. */
    paymentRedirectUrl: text("payment_redirect_url"),
    paidAt: timestamp("paid_at"),
    /**
     * Double opt-in (RFC-FORM-003 §3.5): when the confirmation mail went out, and when the signed token came back.
     * A marketing send requires `confirmed_at`; the capability flips it, and null-until-then is the eligibility rule.
     */
    confirmedAt: timestamp("confirmed_at"),
    confirmationSentAt: timestamp("confirmation_sent_at"),
    /**
     * Partial capture (RFC-FORM-003 §5.2 / D3): the instant this row stopped being half-finished. `created_at` is
     * when the visitor *started*, so without this column "how long did the abandoned ones sit" and "when did the
     * completed ones land" are the same question — and the drop-off report needs them apart.
     */
    submittedAt: timestamp("submitted_at"),
    /**
     * Operator labels (RFC-FORM-003 §6 "add tag").
     *
     * A `text[]` rather than a join table or a jsonb bag: a tag is a short, canonical string attached to one row, the
     * only queries are "the rows carrying X" (`tags @> ARRAY[X]`, which the GIN index serves) and "this row's labels"
     * (a column read). Canonical form is enforced in one place (`normalizeSubmissionTag`), so `vip` and `VIP` cannot
     * become two labels; the array is kept sorted so a row's labels compare equal regardless of insertion order.
     */
    tags: text("tags")
      .array()
      .$type<string[]>()
      .notNull()
      .default(sql`'{}'::text[]`),
    /**
     * The submissions search's generated column (migration `0055`; RFC-FORM-003 §6).
     *
     * `string_agg(value, ' ' ORDER BY key)` over `jsonb_each_text(data)` — the **values**, never the keys, which is
     * the whole point of the search (`?q=email` must not match every row of a form with an email question). Declared
     * here even though the application never writes it, for one operational reason: `db:push` is a documented dev
     * command, and a column the ORM does not know about is a column `push` drops. A generated column cannot contain a
     * subquery, so the aggregation lives in the SQL function the migration creates; `push` on a database that lacks
     * that function fails loudly at DDL time rather than leaving a search that 500s.
     */
    searchText: text("search_text").generatedAlwaysAs(sql`form_submissions_search_text(data)`),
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
    // The settlement subscriber looks a row up by the provider reference, per tenant.
    index("form_submissions_checkout").on(table.orgId, table.paymentCheckoutId),
    // Duplicate suppression and the admin's "spam/partials for this form" filter are one probe per form, not a
    // scan of the tenant's rows: (org, form, status, created_at) is exactly the predicate both use.
    index("form_submissions_form_status_time").on(
      table.orgId,
      table.formId,
      table.status,
      table.createdAt,
    ),
    // Keyset indexes matching the submissions list's total order (`createdAt DESC, id DESC`) and its
    // form / status filters. Migration 0008 adds these beside the older ascending indexes.
    index("form_submissions_form_keyset_idx").on(
      table.orgId,
      table.formId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    index("form_submissions_org_keyset_idx").on(
      table.orgId,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    index("form_submissions_form_status_keyset_idx").on(
      table.orgId,
      table.formId,
      table.status,
      table.createdAt.desc(),
      table.id.desc(),
    ),
    // "The rows carrying this label", per tenant. GIN over the array is the index the operator's tag filter reads;
    // a btree could only serve an equality on the whole array.
    index("form_submissions_tags").using("gin", table.tags),
    // The submission search reads the generated `search_text` with `ILIKE`, so the index it needs is a GIN trigram
    // over THAT column — not over `data`. It was raw SQL in migration 0055 and was lost when the journal was squashed,
    // which is why it is declared here: the schema must be the source of truth a regenerated baseline reproduces.
    index("form_submissions_search_text_trgm").using("gin", table.searchText.op("gin_trgm_ops")),
  ],
);

export type FormSubmissionRow = typeof formSubmissions.$inferSelect;
export type NewFormSubmissionRow = typeof formSubmissions.$inferInsert;

/**
 * Upload tickets (RFC-FORM-003 §3.2 / D1) — the one-shot authorization for a direct-to-R2 upload.
 *
 * A file never travels through the API body. The browser asks for a ticket, the server writes **this row** and
 * answers with a presigned PUT scoped to `object_key`, a byte ceiling, a MIME allowlist and ≤5 minutes. The row is
 * the authorization: it is what makes "spent once", "the org prefix is the tenancy boundary" and "the size is
 * re-checked against what was declared" implementable at all. A stateless token cannot be spent.
 *
 * `status` is the state the RFC keeps for a scanner it has not built yet: `pending → available` is where an async
 * malware scan slots in without a redesign (`rejected` is a bytes/type mismatch at finalize).
 */
export const formUploadTickets = pgTable(
  "form_upload_tickets",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    formId: uuid("form_id").notNull(),
    formVersion: integer("form_version").notNull(),
    fieldKey: text("field_key").notNull(),
    /** The original file name, for the admin's download list and the stored reference. */
    fileName: text("file_name"),
    /** `forms/{orgId}/{formId}/{fieldKey}/{ticketId}` — the org segment is what a quota sum and a prefix delete key on. */
    objectKey: text("object_key").notNull(),
    /** The ceiling signed into the PUT (content-length) and re-checked after it. */
    maxBytes: integer("max_bytes").notNull(),
    /** What the browser claims the file is; the first bytes are checked against it at finalize (§3.2 rule 5). */
    declaredMime: text("declared_mime").notNull(),
    /** The exact length the browser declared, signed into the PUT so the bucket rejects any other body. */
    declaredBytes: integer("declared_bytes").notNull(),
    /**
     * The SHA-256 the browser declared, signed into the PUT as `x-amz-checksum-sha256` (the bucket refuses a body
     * that does not hash to it) and compared again at finalize. Stored, not merely echoed: a claim nobody records
     * cannot be checked.
     */
    declaredSha256: text("declared_sha256").notNull().default(""),
    allowedMimes: jsonb("allowed_mimes").$type<string[]>().notNull(),
    /** pending | available | spent | rejected */
    status: text("status").notNull().default("pending"),
    expiresAt: timestamp("expires_at").notNull(),
    spentAt: timestamp("spent_at"),
    /** What actually arrived, read back from the object — never what the request said. */
    sizeBytes: integer("size_bytes"),
    contentHash: text("content_hash"),
    /**
     * The immutable copy made at finalize. The staged key stays the ticket's identity (so a retried claim replays),
     * while every read and every delete goes to this key — a later PUT to the staging URL cannot change the bytes a
     * submission references.
     */
    finalObjectKey: text("final_object_key"),
    /** The `asset` document created at finalize, so retention and the media admin stay in one place. */
    assetId: uuid("asset_id"),
    /** Why a ticket was refused (`size_mismatch`, `mime_mismatch`) — the operator's timeline, and the scan hook's future home. */
    rejectReason: text("reject_reason"),
    clientKey: text("client_key"),
    ipHash: text("ip_hash"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (table) => [
    // The key *is* the address the submission references; one row per object, forever.
    uniqueIndex("form_upload_tickets_object_key").on(table.objectKey),
    index("form_upload_tickets_org_form").on(table.orgId, table.formId, table.createdAt),
    index("form_upload_tickets_expiry").on(table.expiresAt),
    // An admin downloads by the `assetId` a submission holds, so that lookup is one probe per tenant.
    index("form_upload_tickets_asset").on(table.orgId, table.assetId),
  ],
);

export type FormUploadTicketRow = typeof formUploadTickets.$inferSelect;
export type NewFormUploadTicketRow = typeof formUploadTickets.$inferInsert;
