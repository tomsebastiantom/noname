import { randomUUID } from "node:crypto";
import type {
  FormSubmissionsRepository,
  NewSubmissionInput,
  SubmissionDTO,
  SubmissionListFilters,
} from "./ports";

/**
 * Purpose-built in-memory `FormSubmissionsRepository` for the forms domain tests.
 *
 * It mirrors the Postgres adapter's observable contract — idempotent insert on `clientKey`, soft delete hidden from
 * `list`, the derived `logic` record read from the row — so a service test asserts form behaviour rather than
 * storage internals.
 */
export function memorySubmissions(): FormSubmissionsRepository & { rows: SubmissionDTO[] } {
  const rows: SubmissionDTO[] = [];
  return {
    rows,
    async insert(input: NewSubmissionInput) {
      if (input.clientKey) {
        const existing = rows.find(
          (row) =>
            row.orgId === input.orgId &&
            row.formId === input.formId &&
            row.clientKey === input.clientKey,
        );
        if (existing) return existing;
      }
      const row: SubmissionDTO = {
        id: randomUUID(),
        orgId: input.orgId,
        formId: input.formId,
        formVersion: input.formVersion,
        status: input.status,
        data: input.data,
        meta: input.meta ?? {},
        logic: input.logic ?? null,
        consentAt: input.consentAt ?? null,
        consentVersion: input.consentVersion ?? null,
        clientKey: input.clientKey ?? null,
        retentionUntil: input.retentionUntil ?? null,
        createdAt: new Date(),
        deletedAt: null,
      };
      rows.push(row);
      return row;
    },
    async findByClientKey(orgId, formId, clientKey) {
      return (
        rows.find(
          (row) => row.orgId === orgId && row.formId === formId && row.clientKey === clientKey,
        ) ?? null
      );
    },
    async findById(orgId, id) {
      return rows.find((row) => row.orgId === orgId && row.id === id) ?? null;
    },
    async list(orgId, filters: SubmissionListFilters = {}) {
      return rows
        .filter((row) => row.orgId === orgId && row.deletedAt === null)
        .filter((row) => !filters.formId || row.formId === filters.formId)
        .filter((row) => !filters.status || row.status === filters.status)
        .slice(0, filters.limit ?? 50);
    },
    async exportRows(orgId, formId, limit) {
      return rows
        .filter((row) => row.orgId === orgId && row.formId === formId && row.deletedAt === null)
        .slice(0, limit);
    },
    async softDelete(orgId, id) {
      const row = rows.find((entry) => entry.orgId === orgId && entry.id === id);
      if (!row) return null;
      row.status = "deleted";
      row.deletedAt = new Date();
      return row;
    },
    async countSubmitted(orgId, formId) {
      return rows.filter(
        (row) => row.orgId === orgId && row.formId === formId && row.status === "submitted",
      ).length;
    },
    async purgeExpired() {
      return 0;
    },
  };
}
