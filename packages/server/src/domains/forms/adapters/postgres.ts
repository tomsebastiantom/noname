import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { StorageError } from "../../../kernel/errors/domain-error";
import {
  isPostgresUniqueViolation,
  translatePostgresError,
} from "../../../kernel/errors/postgres-errors";
import type {
  FormSubmissionsRepository,
  NewSubmissionInput,
  SubmissionDTO,
  SubmissionListFilters,
  SubmissionLogic,
  SubmissionStatus,
} from "../ports";
import { formSubmissions } from "../schema";

type Row = typeof formSubmissions.$inferSelect;

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;
/** Soft-deleted rows are kept this long before the sweep removes them, so a mistaken delete is recoverable. */
const DELETED_GRACE_MS = 30 * 86_400_000;

function toDTO(row: Row): SubmissionDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    formId: row.formId,
    formVersion: row.formVersion,
    status: row.status as SubmissionStatus,
    data: row.data,
    meta: row.meta,
    logic: readLogic(row.meta),
    consentAt: row.consentAt,
    consentVersion: row.consentVersion,
    clientKey: row.clientKey,
    retentionUntil: row.retentionUntil,
    createdAt: row.createdAt,
    deletedAt: row.deletedAt,
  };
}

/**
 * The derived record lives under `meta.logic` (see `ports.ts` for why it is not three columns). Reading it here —
 * one accessor, not a convention every caller re-implements — is what keeps the bag an implementation detail.
 */
function readLogic(meta: Record<string, unknown> | null | undefined): SubmissionLogic | null {
  const raw = meta?.logic;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const visible = Array.isArray(record.visible)
    ? record.visible.filter((key): key is string => typeof key === "string")
    : [];
  const computed: Record<string, number> = {};
  if (record.computed && typeof record.computed === "object" && !Array.isArray(record.computed)) {
    for (const [key, value] of Object.entries(record.computed as Record<string, unknown>)) {
      if (typeof value === "number" && Number.isFinite(value)) computed[key] = value;
    }
  }
  const ending = typeof record.ending === "string" ? record.ending : null;
  return { visible, computed, ending };
}

/**
 * Postgres repository for `form_submissions`.
 *
 * The insert is idempotent on `(orgId, formId, clientKey)`: a duplicate returns the existing row instead of throwing,
 * because a retried submit must look like a success to the visitor and must not create a second row. Any other unique
 * violation still throws.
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

  return {
    async insert(input: NewSubmissionInput): Promise<SubmissionDTO> {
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

    async list(orgId, filters: SubmissionListFilters = {}) {
      const clauses = [eq(formSubmissions.orgId, orgId), isNull(formSubmissions.deletedAt)];
      if (filters.formId) clauses.push(eq(formSubmissions.formId, filters.formId));
      if (filters.status) clauses.push(eq(formSubmissions.status, filters.status));
      if (filters.before) clauses.push(lt(formSubmissions.createdAt, filters.before));
      const limit = Math.min(filters.limit ?? DEFAULT_LIMIT, MAX_LIMIT);
      const rows = await db
        .select()
        .from(formSubmissions)
        .where(and(...clauses))
        .orderBy(desc(formSubmissions.createdAt), desc(formSubmissions.id))
        .limit(limit);
      return rows.map(toDTO);
    },

    async exportRows(orgId, formId, limit) {
      // Bypasses MAX_LIMIT deliberately; the bound is the export cap (the caller asks for cap+1 to
      // detect overflow), never the page size.
      const bounded = Math.min(Math.max(limit, 1), 10_001);
      const rows = await db
        .select()
        .from(formSubmissions)
        .where(
          and(
            eq(formSubmissions.orgId, orgId),
            eq(formSubmissions.formId, formId),
            isNull(formSubmissions.deletedAt),
          ),
        )
        .orderBy(desc(formSubmissions.createdAt), desc(formSubmissions.id))
        .limit(bounded);
      return rows.map(toDTO);
    },

    async softDelete(orgId, id) {
      const [row] = await db
        .update(formSubmissions)
        .set({ status: "deleted", deletedAt: new Date() })
        .where(and(eq(formSubmissions.orgId, orgId), eq(formSubmissions.id, id)))
        .returning();
      return row ? toDTO(row) : null;
    },

    async countSubmitted(orgId, formId) {
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(formSubmissions)
        .where(
          and(
            eq(formSubmissions.orgId, orgId),
            eq(formSubmissions.formId, formId),
            eq(formSubmissions.status, "submitted"),
            isNull(formSubmissions.deletedAt),
          ),
        );
      return row?.count ?? 0;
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
