import { submissionLogicSchema } from "@noname/contracts";
import { and, desc, eq, getTableColumns, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { StorageError } from "../../../kernel/errors/domain-error";
import {
  isPostgresUniqueViolation,
  translatePostgresError,
} from "../../../kernel/errors/postgres-errors";
import { noteSwallowed } from "../../../platform/swallowed";
import type {
  FormSubmissionsRepository,
  NewSubmissionInput,
  PaymentSettlementInput,
  SubmissionCounts,
  SubmissionDTO,
  SubmissionListFilters,
  SubmissionListRow,
  SubmissionLogic,
  SubmissionPayment,
  SubmissionStatus,
} from "../ports";
import { formSubmissions } from "../schema";
import { containsLikePattern } from "../../../kernel/sql/like";
import { SEARCH_TERMS_MAX, searchTerms } from "../search";

type Row = typeof formSubmissions.$inferSelect;

/** Recent-submission scans (spam duplicate checks) stay bounded at the page-size ceiling. */
const MAX_LIMIT = 200;
/** Soft-deleted rows are kept this long before the sweep removes them, so a mistaken delete is recoverable. */
const DELETED_GRACE_MS = 30 * 86_400_000;

/**
 * `min(timestamp)` arrives from postgres-js as a string when the aggregate loses the type OID, so date
 * arithmetic must coerce first — the fake storage always returns `Date`, which is why only the live DB
 * exposed this (`value.getTime is not a function` on the submissions list).
 */
function asDate(value: Date | string | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  return value instanceof Date ? value : new Date(value);
}

/** The single instant the retention sweep will act on, or null when nothing is scheduled. */
export function earliestPurgeInstant(
  nextRetention: Date | string | null | undefined,
  nextDeleted: Date | string | null | undefined,
  graceMs: number,
): Date | null {
  const retention = asDate(nextRetention);
  const deleted = asDate(nextDeleted);
  const tombstone = deleted ? new Date(deleted.getTime() + graceMs) : null;
  const candidates = [retention, tombstone].filter((value): value is Date => value !== null);
  if (candidates.length === 0) return null;
  return new Date(Math.min(...candidates.map((value) => value.getTime())));
}

function toPayment(row: Row): SubmissionPayment | null {
  if (
    row.paymentState === null &&
    row.paymentCheckoutId === null &&
    row.paymentAmountMinor === null
  ) {
    return null;
  }
  return {
    provider: row.paymentProvider,
    checkoutId: row.paymentCheckoutId,
    amountMinor: row.paymentAmountMinor,
    currency: row.paymentCurrency,
    state: (row.paymentState as SubmissionPayment["state"]) ?? null,
    paidAt: row.paidAt,
    redirectUrl: row.paymentRedirectUrl,
  };
}

function toDTO(row: Row): SubmissionDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    formId: row.formId,
    formVersion: row.formVersion,
    status: row.status as SubmissionStatus,
    data: row.data,
    meta: row.meta,
    logic: readLogic(row),
    consentAt: row.consentAt,
    consentVersion: row.consentVersion,
    clientKey: row.clientKey,
    retentionUntil: row.retentionUntil,
    // A row written before the column existed reads `[]` from the DEFAULT; the cast is the driver's array type.
    tags: row.tags ?? [],
    createdAt: row.createdAt,
    submittedAt: row.submittedAt,
    confirmedAt: row.confirmedAt,
    confirmationSentAt: row.confirmationSentAt,
    payment: toPayment(row),
    deletedAt: row.deletedAt,
  };
}

/**
 * The derived record lives under `meta.logic` (see `ports.ts` for why it is not three columns).
 *
 * It is read through the contract, never coerced — but a record that does not match it does **not** fail the read.
 * `meta.logic` is a reconstruction aid written beside the answers; the answers themselves are intact and are what an
 * operator opens the row for. A `ContractError` here would 500 the whole submissions list because one row has a bad
 * bag, so the record is dropped and the violation is counted through `noteSwallowed` — visible, not fatal.
 */
function readLogic(row: Row): SubmissionLogic | null {
  const raw = row.meta?.logic;
  if (raw === undefined) return null;
  const parsed = submissionLogicSchema.safeParse(raw);
  if (!parsed.success) {
    noteSwallowed("forms.submissions.logic", parsed.error);
    return null;
  }
  return parsed.data;
}

/**
 * Postgres repository for `form_submissions`.
 *
 * The insert is idempotent on `(orgId, formId, clientKey)`: a duplicate returns the existing row instead of throwing,
 * because a retried submit must look like a success to the visitor and must not create a second row. Any other unique
 * violation still throws.
 *
 * `complete` and `savePartial` are deliberately **not** `insert`: a partial completing is the same row updated in
 * place (RFC-FORM-003 §5.2 rule 2), and an idempotent replay of an already-submitted request must return the stored
 * row untouched rather than re-labelling it `partial`.
 */
export function createPostgresFormSubmissionsRepository(db: Database): FormSubmissionsRepository {
  async function findByClientKey(
    orgId: string,
    formId: string,
    clientKey: string,
  ): Promise<SubmissionDTO | null> {
    const [row] = await db
      .select()
      .from(formSubmissions)
      .where(
        and(
          eq(formSubmissions.orgId, orgId),
          eq(formSubmissions.formId, formId),
          eq(formSubmissions.clientKey, clientKey),
        ),
      )
      .limit(1);
    return row ? toDTO(row) : null;
  }

  function paymentColumns(payment: SubmissionPayment | null | undefined) {
    if (!payment) return {};
    return {
      paymentProvider: payment.provider,
      paymentCheckoutId: payment.checkoutId,
      paymentAmountMinor: payment.amountMinor,
      paymentCurrency: payment.currency,
      paymentState: payment.state,
      paymentRedirectUrl: payment.redirectUrl,
      paidAt: payment.paidAt,
    };
  }

  async function insert(input: NewSubmissionInput): Promise<SubmissionDTO> {
    try {
      const [row] = await db
        .insert(formSubmissions)
        .values({
          orgId: input.orgId,
          formId: input.formId,
          formVersion: input.formVersion,
          status: input.status,
          data: input.data,
          meta: input.logic ? { ...(input.meta ?? {}), logic: input.logic } : (input.meta ?? {}),
          consentAt: input.consentAt ?? null,
          consentVersion: input.consentVersion ?? null,
          clientKey: input.clientKey ?? null,
          retentionUntil: input.retentionUntil ?? null,
          submittedAt: input.submittedAt ?? null,
          confirmedAt: input.confirmedAt ?? null,
          ...(input.tags === undefined ? {} : { tags: input.tags }),
          ...paymentColumns(input.payment),
        })
        .returning();
      if (!row) throw new StorageError("Failed to insert form submission");
      return toDTO(row);
    } catch (err) {
      if (input.clientKey && isPostgresUniqueViolation(err)) {
        const existing = await findByClientKey(input.orgId, input.formId, input.clientKey);
        if (existing) return existing;
      }
      throw translatePostgresError(err, { orgId: input.orgId, formId: input.formId });
    }
  }

  return {
    insert,

    async savePartial(input: NewSubmissionInput): Promise<SubmissionDTO> {
      const existing = input.clientKey
        ? await findByClientKey(input.orgId, input.formId, input.clientKey)
        : null;
      // A completed submission is never pulled back to `partial`: a stale tab that saves after the visitor has
      // submitted must not un-submit the row.
      if (existing && existing.status !== "partial") return existing;
      if (existing) {
        const [row] = await db
          .update(formSubmissions)
          .set({
            data: input.data,
            meta: input.logic ? { ...(input.meta ?? {}), logic: input.logic } : (input.meta ?? {}),
            formVersion: input.formVersion,
            retentionUntil: input.retentionUntil ?? existing.retentionUntil,
          })
          .where(
            and(
              eq(formSubmissions.orgId, input.orgId),
              eq(formSubmissions.id, existing.id),
              eq(formSubmissions.status, "partial"),
            ),
          )
          .returning();
        return row ? toDTO(row) : existing;
      }
      return insert(input);
    },

    async complete(input: NewSubmissionInput): Promise<SubmissionDTO> {
      const existing = input.clientKey
        ? await findByClientKey(input.orgId, input.formId, input.clientKey)
        : null;
      // An idempotent replay of a real submit: the stored row is the record, not this payload.
      if (existing && existing.status !== "partial") return existing;
      if (existing) {
        const [row] = await db
          .update(formSubmissions)
          .set({
            status: input.status,
            data: input.data,
            meta: input.logic ? { ...(input.meta ?? {}), logic: input.logic } : (input.meta ?? {}),
            consentAt: input.consentAt ?? null,
            consentVersion: input.consentVersion ?? null,
            retentionUntil: input.retentionUntil ?? null,
            submittedAt: input.submittedAt ?? new Date(),
            ...paymentColumns(input.payment),
          })
          .where(
            and(
              eq(formSubmissions.orgId, input.orgId),
              eq(formSubmissions.id, existing.id),
              eq(formSubmissions.status, "partial"),
            ),
          )
          .returning();
        // Lost the race against another completion: that writer's row is the submission.
        if (!row) {
          return (await findByClientKey(input.orgId, input.formId, input.clientKey!)) ?? existing;
        }
        return toDTO(row);
      }
      return insert(input);
    },

    findByClientKey,

    async findById(orgId, id) {
      // Tenant boundary: another org's id is indistinguishable from a missing one.
      const [row] = await db
        .select()
        .from(formSubmissions)
        .where(and(eq(formSubmissions.orgId, orgId), eq(formSubmissions.id, id)))
        .limit(1);
      return row ? toDTO(row) : null;
    },

    async findByIds(orgId, ids) {
      if (ids.length === 0) return [];
      // One probe for the whole selection: a 100-id batch must not be a hundred round trips. The org clause is the
      // tenant boundary and the caller checks the form on each row; an id of another tenant simply is not returned.
      const rows = await db
        .select()
        .from(formSubmissions)
        .where(and(eq(formSubmissions.orgId, orgId), inArray(formSubmissions.id, ids)));
      return rows.map(toDTO);
    },

    async findByCheckoutId(orgId, checkoutId) {
      const [row] = await db
        .select()
        .from(formSubmissions)
        .where(
          and(eq(formSubmissions.orgId, orgId), eq(formSubmissions.paymentCheckoutId, checkoutId)),
        )
        .limit(1);
      return row ? toDTO(row) : null;
    },

    async list(orgId, filters: SubmissionListFilters = {}, page) {
      const clauses = [eq(formSubmissions.orgId, orgId), isNull(formSubmissions.deletedAt)];
      if (filters.formId) clauses.push(eq(formSubmissions.formId, filters.formId));
      if (filters.status) clauses.push(eq(formSubmissions.status, filters.status));
      // The date window: `after` is inclusive (the operator's "from"), `before` exclusive (their "to").
      if (filters.after) clauses.push(gte(formSubmissions.createdAt, filters.after));
      if (filters.before) clauses.push(lt(formSubmissions.createdAt, filters.before));
      // Composite keyset in the exact order below: `(created_at, id) < (position.createdAt, position.id)`.
      // The timestamp position is an exact microsecond literal, so equal timestamps are paged by id instead of
      // being skipped by a `created_at < cursor` cutoff (the old `before` cursor's correctness bug).
      if (page.position) {
        clauses.push(
          sql`(${formSubmissions.createdAt}, ${formSubmissions.id}) < (${page.position[0]}::timestamp, ${page.position[1]}::uuid)`,
        );
      }
      // The search is one bounded `LIKE` per term over the **answer values**, through the generated `search_text`
      // column (`0055_l19_forms_ops.sql`): that column is `string_agg` over `jsonb_each_text(data)`, so the values —
      // never the keys — are what matches, and the GIN trigram index over it is what the planner can actually read.
      //
      // Indexing `data::text` and keeping the old clause would have bought nothing: an index on an expression the
      // predicate does not reference is never used (the L17 handoff §5.3 recorded the pair for this reason). Terms
      // are ANDed; each is escaped so `%` and `_` are the operator's literal characters.
      //
      // The service refuses a query with more than `SEARCH_TERMS_MAX` terms (a named 400, because a silently dropped
      // term would return *more* rows under AND); the slice here is the adapter's own bound, not a second rule.
      for (const term of searchTerms(filters.q).slice(0, SEARCH_TERMS_MAX)) {
        clauses.push(sql`search_text ilike ${containsLikePattern(term)} escape '\\'`);
      }
      // One label, matched by the array containment the GIN index serves — not a text search over the label list.
      if (filters.tag) clauses.push(sql`${formSubmissions.tags} @> array[${filters.tag}]::text[]`);
      const rows = await db
        .select({
          ...getTableColumns(formSubmissions),
          cursorCreatedAt: sql<string>`to_char(${formSubmissions.createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
        })
        .from(formSubmissions)
        .where(and(...clauses))
        .orderBy(desc(formSubmissions.createdAt), desc(formSubmissions.id))
        // One extra row makes the continuation factual; the service slices to `limit`.
        .limit(page.limit + 1);
      return rows.map(({ cursorCreatedAt, ...row }): SubmissionListRow => ({
        ...toDTO(row),
        cursorCreatedAt,
      }));
    },

    async exportRows(orgId, formId, limit, filters = {}) {
      // Bypasses MAX_LIMIT deliberately; the bound is the export cap (the caller asks for cap+1 to
      // detect overflow), never the page size.
      const bounded = Math.min(Math.max(limit, 1), 10_001);
      const clauses = [
        eq(formSubmissions.orgId, orgId),
        eq(formSubmissions.formId, formId),
        isNull(formSubmissions.deletedAt),
      ];
      // The preset's filter is applied here, before the cap: the caller must never receive "not truncated" for a
      // read that dropped the rows it was asked for. An **empty** list matches nothing — "no clause" would silently
      // mean "every status", which is how a contacts export leaked partials and spam.
      if (filters.allStatuses === true) {
        // every status: no clause
      } else if (filters.statuses === undefined) {
        // legacy callers that pass no filter at all keep the old "every row" read (the reports export)
      } else if (filters.statuses.length > 0) {
        clauses.push(inArray(formSubmissions.status, filters.statuses));
      } else {
        clauses.push(sql`false`);
      }
      if (filters.from) clauses.push(gte(formSubmissions.createdAt, filters.from));
      if (filters.to) clauses.push(lt(formSubmissions.createdAt, filters.to));
      const rows = await db
        .select()
        .from(formSubmissions)
        .where(and(...clauses))
        .orderBy(desc(formSubmissions.createdAt), desc(formSubmissions.id))
        .limit(bounded);
      return rows.map(toDTO);
    },

    async countByStatus(orgId, formId) {
      // One grouped read, not one query per badge: the admin renders six numbers per form.
      const clauses = [eq(formSubmissions.orgId, orgId), isNull(formSubmissions.deletedAt)];
      if (formId) clauses.push(eq(formSubmissions.formId, formId));
      const rows = await db
        .select({ status: formSubmissions.status, count: sql<number>`count(*)::int` })
        .from(formSubmissions)
        .where(and(...clauses))
        .groupBy(formSubmissions.status);
      const counts: SubmissionCounts = {
        total: 0,
        submitted: 0,
        partial: 0,
        spam: 0,
        awaiting_payment: 0,
        paid: 0,
      };
      for (const row of rows) {
        counts.total += row.count;
        switch (row.status) {
          case "submitted":
          case "partial":
          case "spam":
          case "awaiting_payment":
          case "paid":
            counts[row.status] += row.count;
            break;
          default:
            // `deleted` rows carry a `deletedAt` and are excluded by the clause above; an unknown status is counted
            // in `total` only, so a future lifecycle value cannot be silently reported as one of the five.
            break;
        }
      }
      return counts;
    },

    async softDelete(orgId, id) {
      const [row] = await db
        .update(formSubmissions)
        .set({ status: "deleted", deletedAt: new Date() })
        .where(and(eq(formSubmissions.orgId, orgId), eq(formSubmissions.id, id)))
        .returning();
      return row ? toDTO(row) : null;
    },

    async markSpam(orgId, id, meta) {
      // Conditional exactly as the service's per-id rule: only a live, non-paid row can be relabelled. Encoding it
      // here too means a stale selection (the row was paid by a webhook between the page load and the click) is
      // refused by the write, not just by the read that decided to attempt it.
      const [row] = await db
        .update(formSubmissions)
        .set({
          status: "spam",
          meta: sql`${formSubmissions.meta} || ${JSON.stringify(meta)}::jsonb`,
        })
        .where(
          and(
            eq(formSubmissions.orgId, orgId),
            eq(formSubmissions.id, id),
            isNull(formSubmissions.deletedAt),
            inArray(formSubmissions.status, ["submitted", "partial", "spam"]),
          ),
        )
        .returning();
      return row ? toDTO(row) : null;
    },

    async tag(orgId, id, tags, mode) {
      // An empty list is not a write: answer with the row as it stands (a `tag: []` cannot arrive from the contract,
      // but the repository does not depend on its caller for that).
      if (tags.length === 0) {
        const [current] = await db
          .select()
          .from(formSubmissions)
          .where(and(eq(formSubmissions.orgId, orgId), eq(formSubmissions.id, id)))
          .limit(1);
        return current ? toDTO(current) : null;
      }
      // Atomic on purpose: the array is recomputed **in the database** from the stored value, so two operators
      // tagging the same row from two tabs both keep their label (a read-modify-write would lose one). `add` unions
      // and sorts, so the stored array is canonical; `remove` subtracts and preserves the stored order.
      //
      // `COLLATE "C"` is not a detail: the JS side sorts with `Array.prototype.sort` (byte order), and a database
      // ordering under, say, `en_US.UTF-8` ignores punctuation at the primary level — so `-` and `.` would move and the
      // same set of labels would come back in two different orders depending on which path wrote it. Byte order is the
      // one both sides can agree on, and canonical tags are ASCII by construction.
      const next =
        mode === "add"
          ? sql`array(select distinct t from unnest(${formSubmissions.tags} || ${tags}::text[]) as t order by t collate "C")`
          : sql`array(select t from unnest(${formSubmissions.tags}) as t where t <> all(${tags}::text[]))`;
      const [row] = await db
        .update(formSubmissions)
        .set({ tags: next })
        .where(and(eq(formSubmissions.orgId, orgId), eq(formSubmissions.id, id)))
        .returning();
      return row ? toDTO(row) : null;
    },

    async deleteById(orgId, id) {
      const deleted = await db
        .delete(formSubmissions)
        .where(and(eq(formSubmissions.orgId, orgId), eq(formSubmissions.id, id)))
        .returning({ id: formSubmissions.id });
      return deleted.length > 0;
    },

    async retention(orgId, formId) {
      const [row] = await db
        .select({
          rows: sql<number>`count(*) filter (where ${formSubmissions.deletedAt} is null)::int`,
          archived: sql<number>`count(*) filter (where ${formSubmissions.deletedAt} is not null)::int`,
          oldestAt: sql<Date | null>`min(${formSubmissions.createdAt}) filter (where ${formSubmissions.deletedAt} is null)`,
          nextRetention: sql<Date | null>`min(${formSubmissions.retentionUntil}) filter (where ${formSubmissions.deletedAt} is null and ${formSubmissions.retentionUntil} is not null)`,
          nextDeleted: sql<Date | null>`min(${formSubmissions.deletedAt}) filter (where ${formSubmissions.deletedAt} is not null)`,
        })
        .from(formSubmissions)
        .where(and(eq(formSubmissions.orgId, orgId), eq(formSubmissions.formId, formId)));
      const nextPurgeAt = earliestPurgeInstant(
        row?.nextRetention,
        row?.nextDeleted,
        DELETED_GRACE_MS,
      );
      return {
        rows: row?.rows ?? 0,
        archived: row?.archived ?? 0,
        oldestAt: asDate(row?.oldestAt),
        nextPurgeAt,
      };
    },

    async countSubmitted(orgId, formId) {
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(formSubmissions)
        .where(
          and(
            eq(formSubmissions.orgId, orgId),
            eq(formSubmissions.formId, formId),
            // A paid form's completed rows are `submitted` and `paid`: counting only the first would let the
            // response cap drift past its limit by the number of payments.
            inArray(formSubmissions.status, ["submitted", "paid", "awaiting_payment"]),
            isNull(formSubmissions.deletedAt),
          ),
        );
      return row?.count ?? 0;
    },

    async recentSubmitted(orgId, formId, since, limit) {
      const rows = await db
        .select()
        .from(formSubmissions)
        .where(
          and(
            eq(formSubmissions.orgId, orgId),
            eq(formSubmissions.formId, formId),
            inArray(formSubmissions.status, ["submitted", "paid", "awaiting_payment"]),
            gte(formSubmissions.createdAt, since),
            isNull(formSubmissions.deletedAt),
          ),
        )
        .orderBy(desc(formSubmissions.createdAt))
        .limit(Math.min(Math.max(limit, 1), MAX_LIMIT));
      return rows.map(toDTO);
    },

    async attachPayment(orgId, id, payment, status, dataPatch) {
      const [row] = await db
        .update(formSubmissions)
        .set({
          status,
          ...paymentColumns(payment),
          ...(dataPatch && Object.keys(dataPatch).length > 0
            ? { data: sql`${formSubmissions.data} || ${JSON.stringify(dataPatch)}::jsonb` }
            : {}),
        })
        .where(
          and(
            eq(formSubmissions.orgId, orgId),
            eq(formSubmissions.id, id),
            // A retried submit must not move a settled row back to `awaiting_payment` (RFC-FORM-003 §3.3): the
            // reference only lands while there is nothing to overwrite.
            or(
              isNull(formSubmissions.paymentState),
              eq(formSubmissions.paymentState, "awaiting_payment"),
            ),
          ),
        )
        .returning();
      return row ? toDTO(row) : null;
    },

    async settlePayment(orgId, id, settlement: PaymentSettlementInput, dataPatch) {
      const [row] = await db
        .update(formSubmissions)
        .set({
          paymentState: settlement.state,
          paymentProvider: settlement.provider,
          // A refund is not a new payment: keep the instant the money actually arrived.
          ...(settlement.state === "paid" ? { paidAt: settlement.paidAt } : {}),
          // A paid row is `paid`; a failed payment leaves the row awaiting, so the operator still sees a row that
          // exists and did not complete (RFC-FORM-003 §3.3). A refund does not un-submit the submission.
          status:
            settlement.state === "paid"
              ? "paid"
              : settlement.state === "failed"
                ? "awaiting_payment"
                : "paid",
          ...(settlement.meta === undefined
            ? {}
            : { meta: sql`${formSubmissions.meta} || ${JSON.stringify(settlement.meta)}::jsonb` }),
          ...(dataPatch && Object.keys(dataPatch).length > 0
            ? { data: sql`${formSubmissions.data} || ${JSON.stringify(dataPatch)}::jsonb` }
            : {}),
        })
        .where(and(eq(formSubmissions.orgId, orgId), eq(formSubmissions.id, id)))
        .returning();
      return row ? toDTO(row) : null;
    },

    async markConfirmed(orgId, id, at) {
      // Conditional on null: the confirmation is single use even if the link is opened twice concurrently.
      const [row] = await db
        .update(formSubmissions)
        .set({ confirmedAt: at })
        .where(
          and(
            eq(formSubmissions.orgId, orgId),
            eq(formSubmissions.id, id),
            isNull(formSubmissions.confirmedAt),
          ),
        )
        .returning();
      return row ? toDTO(row) : null;
    },

    async markConfirmationSent(orgId, id, at) {
      await db
        .update(formSubmissions)
        .set({ confirmationSentAt: at })
        .where(and(eq(formSubmissions.orgId, orgId), eq(formSubmissions.id, id)));
    },

    async listExpired(now, limit) {
      const rows = await db
        .select()
        .from(formSubmissions)
        .where(
          or(
            lt(formSubmissions.retentionUntil, now),
            and(
              eq(formSubmissions.status, "deleted"),
              lt(formSubmissions.deletedAt, new Date(now.getTime() - DELETED_GRACE_MS)),
            ),
          ),
        )
        .limit(limit);
      return rows.map(toDTO);
    },

    async purgeExpired(now, limit) {
      // Bounded delete: pick the ids first so one sweep cannot hold a long lock on a large table.
      const expired = await db
        .select({ id: formSubmissions.id })
        .from(formSubmissions)
        .where(
          or(
            lt(formSubmissions.retentionUntil, now),
            and(
              eq(formSubmissions.status, "deleted"),
              lt(formSubmissions.deletedAt, new Date(now.getTime() - DELETED_GRACE_MS)),
            ),
          ),
        )
        .limit(limit);
      if (expired.length === 0) return 0;
      const ids = expired.map((row) => row.id);
      const deleted = await db
        .delete(formSubmissions)
        .where(inArray(formSubmissions.id, ids))
        .returning({ id: formSubmissions.id });
      return deleted.length;
    },
  };
}
