import { randomUUID } from "node:crypto";
import type {
  FormSubmissionsRepository,
  NewSubmissionInput,
  PaymentSettlementInput,
  SubmissionDTO,
  SubmissionListFilters,
  SubmissionListRow,
} from "./ports";
import { searchTerms } from "./search";

/** The exact literal the Postgres adapter's `to_char` returns (microseconds, UTC). */
function cursorTimestamp(at: Date): string {
  return `${at.toISOString().slice(0, -1)}000`;
}

/**
 * Purpose-built in-memory `FormSubmissionsRepository` for the forms domain tests.
 *
 * It mirrors the Postgres adapter's observable contract — idempotent insert on `clientKey`, a partial completing the
 * same row in place, soft delete hidden from `list`, the derived `logic` record read from the row — so a service
 * test asserts form behaviour rather than storage internals. The order-sensitive parts (`savePartial` never
 * un-submits, `complete` completes only a partial) are the properties the RFC's §5.2 rules turn on, so they are
 * implemented here exactly as the SQL does.
 */
export function memorySubmissions(): FormSubmissionsRepository & { rows: SubmissionDTO[] } {
  const rows: SubmissionDTO[] = [];

  function toRow(input: NewSubmissionInput, id = randomUUID()): SubmissionDTO {
    return {
      id,
      orgId: input.orgId,
      formId: input.formId,
      formVersion: input.formVersion,
      status: input.status,
      data: input.data,
      meta: input.logic ? { ...(input.meta ?? {}), logic: input.logic } : (input.meta ?? {}),
      logic: input.logic ?? null,
      consentAt: input.consentAt ?? null,
      consentVersion: input.consentVersion ?? null,
      clientKey: input.clientKey ?? null,
      retentionUntil: input.retentionUntil ?? null,
      tags: [...(input.tags ?? [])].sort(),
      createdAt: new Date(),
      submittedAt: input.submittedAt ?? null,
      confirmedAt: input.confirmedAt ?? null,
      confirmationSentAt: null,
      payment: input.payment
        ? { ...input.payment, redirectUrl: input.payment.redirectUrl ?? null }
        : null,
      deletedAt: null,
    };
  }

  function findByClientKey(orgId: string, formId: string, clientKey: string): SubmissionDTO | null {
    return (
      rows.find(
        (row) => row.orgId === orgId && row.formId === formId && row.clientKey === clientKey,
      ) ?? null
    );
  }

  function insert(input: NewSubmissionInput): SubmissionDTO {
    if (input.clientKey) {
      const existing = findByClientKey(input.orgId, input.formId, input.clientKey);
      if (existing) return existing;
    }
    const row = toRow(input);
    rows.push(row);
    return row;
  }

  return {
    rows,
    async insert(input: NewSubmissionInput) {
      return insert(input);
    },

    async savePartial(input: NewSubmissionInput) {
      const existing = input.clientKey
        ? findByClientKey(input.orgId, input.formId, input.clientKey)
        : null;
      if (existing && existing.status !== "partial") return existing;
      if (existing) {
        existing.data = input.data;
        existing.meta = input.logic
          ? { ...(input.meta ?? {}), logic: input.logic }
          : (input.meta ?? {});
        existing.formVersion = input.formVersion;
        existing.retentionUntil = input.retentionUntil ?? existing.retentionUntil;
        return existing;
      }
      return insert(input);
    },

    async complete(input: NewSubmissionInput) {
      const existing = input.clientKey
        ? findByClientKey(input.orgId, input.formId, input.clientKey)
        : null;
      if (existing && existing.status !== "partial") return existing;
      if (existing) {
        existing.status = input.status;
        existing.data = input.data;
        existing.meta = input.logic
          ? { ...(input.meta ?? {}), logic: input.logic }
          : (input.meta ?? {});
        existing.logic = input.logic ?? null;
        existing.consentAt = input.consentAt ?? null;
        existing.consentVersion = input.consentVersion ?? null;
        existing.retentionUntil = input.retentionUntil ?? null;
        existing.submittedAt = input.submittedAt ?? new Date();
        existing.payment = input.payment ?? null;
        return existing;
      }
      return insert(input);
    },

    async findByClientKey(orgId, formId, clientKey) {
      return findByClientKey(orgId, formId, clientKey);
    },

    async findById(orgId, id) {
      return rows.find((row) => row.orgId === orgId && row.id === id) ?? null;
    },

    async findByIds(orgId, ids) {
      const wanted = new Set(ids);
      return rows.filter((row) => row.orgId === orgId && wanted.has(row.id));
    },

    async findByCheckoutId(orgId, checkoutId) {
      return (
        rows.find((row) => row.orgId === orgId && row.payment?.checkoutId === checkoutId) ?? null
      );
    },

    async list(orgId, filters: SubmissionListFilters = {}, page) {
      return (
        rows
          .filter((row) => row.orgId === orgId && row.deletedAt === null)
          .filter((row) => !filters.formId || row.formId === filters.formId)
          .filter((row) => !filters.status || row.status === filters.status)
          .filter((row) => !filters.after || row.createdAt >= filters.after)
          .filter((row) => !filters.before || row.createdAt < filters.before)
          // The label filter mirrors the adapter's `tags @> ARRAY[tag]`.
          .filter((row) => !filters.tag || row.tags.includes(filters.tag))
          // The search mirrors the adapter: every term must appear (case-insensitively) in one of the answer values,
          // never in a field key.
          .filter((row) => {
            const terms = searchTerms(filters.q);
            if (terms.length === 0) return true;
            const values = Object.values(row.data).map((value) =>
              typeof value === "string" ? value.toLowerCase() : JSON.stringify(value).toLowerCase(),
            );
            return terms.every((term) =>
              values.some((value) => value.includes(term.toLowerCase())),
            );
          })
          .map(
            (row): SubmissionListRow => ({
              ...row,
              cursorCreatedAt: cursorTimestamp(row.createdAt),
            }),
          )
          .filter((row) => {
            if (!page.position) return true;
            const [at, id] = page.position;
            return row.cursorCreatedAt < at || (row.cursorCreatedAt === at && row.id < id);
          })
          .sort((a, b) => {
            const byTime = b.createdAt.getTime() - a.createdAt.getTime();
            return byTime !== 0 ? byTime : a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
          })
          .slice(0, page.limit + 1)
      );
    },

    async exportRows(orgId, formId, limit, filters = {}) {
      return rows
        .filter((row) => row.orgId === orgId && row.formId === formId && row.deletedAt === null)
        .filter((row) => {
          // Mirrors the SQL: an empty list matches nothing; omitting it keeps the legacy "every row" read.
          if (filters.allStatuses === true || filters.statuses === undefined) return true;
          return filters.statuses.length > 0 && filters.statuses.includes(row.status);
        })
        .filter((row) => !filters.from || row.createdAt >= filters.from)
        .filter((row) => !filters.to || row.createdAt < filters.to)
        .slice(0, limit);
    },

    async countByStatus(orgId, formId) {
      const counts = {
        total: 0,
        submitted: 0,
        partial: 0,
        spam: 0,
        awaiting_payment: 0,
        paid: 0,
      };
      for (const row of rows) {
        if (row.orgId !== orgId || row.deletedAt !== null) continue;
        if (formId && row.formId !== formId) continue;
        counts.total += 1;
        if (
          row.status === "submitted" ||
          row.status === "partial" ||
          row.status === "spam" ||
          row.status === "awaiting_payment" ||
          row.status === "paid"
        ) {
          counts[row.status] += 1;
        }
      }
      return counts;
    },

    async softDelete(orgId, id) {
      const row = rows.find((entry) => entry.orgId === orgId && entry.id === id);
      if (!row) return null;
      row.status = "deleted";
      row.deletedAt = new Date();
      return row;
    },

    async markSpam(orgId, id, meta) {
      const row = rows.find(
        (entry) =>
          entry.orgId === orgId &&
          entry.id === id &&
          entry.deletedAt === null &&
          (entry.status === "submitted" || entry.status === "partial" || entry.status === "spam"),
      );
      if (!row) return null;
      row.status = "spam";
      row.meta = { ...row.meta, ...meta };
      return row;
    },

    async deleteById(orgId, id) {
      const index = rows.findIndex((entry) => entry.orgId === orgId && entry.id === id);
      if (index < 0) return false;
      rows.splice(index, 1);
      return true;
    },

    async tag(orgId, id, tags, mode) {
      const row = rows.find((entry) => entry.orgId === orgId && entry.id === id);
      if (!row) return null;
      // Mirrors the SQL: `add` unions and sorts, `remove` subtracts and keeps the stored order.
      row.tags =
        mode === "add"
          ? [...new Set([...row.tags, ...tags])].sort()
          : row.tags.filter((tag) => !tags.includes(tag));
      return row;
    },

    async retention(orgId, formId) {
      const forForm = rows.filter((row) => row.orgId === orgId && row.formId === formId);
      const live = forForm.filter((row) => row.deletedAt === null);
      const tombstones = forForm.filter((row) => row.deletedAt !== null);
      // The adapter's tombstone grace is 30 days; mirrored here so the service test asserts the same instant the
      // SQL would produce.
      const candidates = [
        ...live.map((row) => row.retentionUntil).filter((value): value is Date => value !== null),
        ...tombstones
          .map((row) => row.deletedAt)
          .filter((value): value is Date => value !== null)
          .map((value) => new Date(value.getTime() + 30 * 86_400_000)),
      ];
      return {
        rows: live.length,
        archived: tombstones.length,
        oldestAt:
          live.length === 0
            ? null
            : new Date(Math.min(...live.map((row) => row.createdAt.getTime()))),
        nextPurgeAt:
          candidates.length === 0
            ? null
            : new Date(Math.min(...candidates.map((value) => value.getTime()))),
      };
    },

    async countSubmitted(orgId, formId) {
      // Mirrors the SQL: a paid form's completed rows are `submitted`, `awaiting_payment` and `paid`; counting only
      // the first would let the response cap drift past its limit by the number of payments.
      return rows.filter(
        (row) =>
          row.orgId === orgId &&
          row.formId === formId &&
          (row.status === "submitted" ||
            row.status === "awaiting_payment" ||
            row.status === "paid"),
      ).length;
    },

    async recentSubmitted(orgId, formId, since) {
      return rows.filter(
        (row) =>
          row.orgId === orgId &&
          row.formId === formId &&
          (row.status === "submitted" ||
            row.status === "awaiting_payment" ||
            row.status === "paid") &&
          row.createdAt >= since &&
          row.deletedAt === null,
      );
    },

    async attachPayment(orgId, id, payment, status, dataPatch) {
      const row = rows.find((entry) => entry.orgId === orgId && entry.id === id);
      if (!row) return null;
      // The conditional update the SQL does: never overwrite a settled reference.
      if (row.payment && row.payment.state !== "awaiting_payment") return row;
      row.payment = payment;
      row.status = status;
      if (dataPatch) row.data = { ...row.data, ...dataPatch };
      return row;
    },

    async settlePayment(orgId, id, settlement: PaymentSettlementInput, dataPatch) {
      const row = rows.find((entry) => entry.orgId === orgId && entry.id === id);
      if (!row) return null;
      row.payment = {
        provider: settlement.provider,
        checkoutId: settlement.checkoutId,
        amountMinor: row.payment?.amountMinor ?? null,
        currency: row.payment?.currency ?? null,
        state: settlement.state,
        // A refund is not a new payment: keep the instant the money arrived.
        paidAt: settlement.state === "paid" ? settlement.paidAt : (row.payment?.paidAt ?? null),
        redirectUrl: row.payment?.redirectUrl ?? null,
      };
      if (dataPatch) row.data = { ...row.data, ...dataPatch };
      row.status =
        settlement.state === "paid"
          ? "paid"
          : settlement.state === "failed"
            ? "awaiting_payment"
            : "paid";
      if (settlement.meta) row.meta = { ...row.meta, ...settlement.meta };
      return row;
    },

    async markConfirmed(orgId, id, at) {
      const row = rows.find((entry) => entry.orgId === orgId && entry.id === id);
      if (!row || row.confirmedAt !== null) return null;
      row.confirmedAt = at;
      return row;
    },

    async markConfirmationSent(orgId, id, at) {
      const row = rows.find((entry) => entry.orgId === orgId && entry.id === id);
      if (row) row.confirmationSentAt = at;
    },

    async listExpired(now, limit) {
      return rows
        .filter(
          (row) =>
            (row.retentionUntil !== null && row.retentionUntil < now) ||
            (row.status === "deleted" && row.deletedAt !== null && row.deletedAt < now),
        )
        .slice(0, limit);
    },

    async purgeExpired() {
      return 0;
    },
  };
}
