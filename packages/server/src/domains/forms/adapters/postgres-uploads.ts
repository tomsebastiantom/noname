import { and, asc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { StorageError } from "../../../kernel/errors/domain-error";
import { translatePostgresError } from "../../../kernel/errors/postgres-errors";
import { formUploadTickets } from "../schema";
import type {
  FinalizeUploadInput,
  FormUploadTicketRepository,
  NewUploadTicketInput,
  UploadTicketDTO,
  UploadTicketStatus,
} from "../uploads";

type Row = typeof formUploadTickets.$inferSelect;

/** Unused-ticket grace: a spent ticket is history (the audit trail of an upload); a pending one is garbage. */
const EXPIRED_GRACE_MS = 24 * 60 * 60 * 1000;

function toDTO(row: Row): UploadTicketDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    formId: row.formId,
    formVersion: row.formVersion,
    fieldKey: row.fieldKey,
    objectKey: row.objectKey,
    fileName: row.fileName,
    maxBytes: row.maxBytes,
    declaredMime: row.declaredMime,
    declaredBytes: row.declaredBytes,
    declaredSha256: row.declaredSha256,
    allowedMimes: row.allowedMimes,
    status: row.status as UploadTicketStatus,
    expiresAt: row.expiresAt,
    spentAt: row.spentAt,
    sizeBytes: row.sizeBytes,
    contentHash: row.contentHash,
    finalObjectKey: row.finalObjectKey,
    assetId: row.assetId,
    rejectReason: row.rejectReason,
    createdAt: row.createdAt,
  };
}

/**
 * Postgres repository for `form_upload_tickets` (RFC-FORM-003 §3.2).
 *
 * `spend` is the single-use guarantee and it is **one conditional update**, not a read-then-write: two finalizes
 * racing for the same ticket cannot both see `pending`, and the ticket must still be inside its window. The winner
 * records what actually arrived (size, digest, asset), which is the audit trail a later malware scanner extends.
 */
export function createPostgresFormUploadTicketRepository(db: Database): FormUploadTicketRepository {
  return {
    async create(input: NewUploadTicketInput): Promise<UploadTicketDTO> {
      try {
        const [row] = await db
          .insert(formUploadTickets)
          .values({
            id: input.id,
            orgId: input.orgId,
            formId: input.formId,
            formVersion: input.formVersion,
            fieldKey: input.fieldKey,
            objectKey: input.objectKey,
            fileName: input.fileName ?? null,
            maxBytes: input.maxBytes,
            declaredMime: input.declaredMime,
            declaredBytes: input.declaredBytes,
            declaredSha256: input.declaredSha256,
            allowedMimes: input.allowedMimes,
            expiresAt: input.expiresAt,
            clientKey: input.clientKey ?? null,
            ipHash: input.ipHash ?? null,
          })
          .returning();
        if (!row) throw new StorageError("Failed to insert upload ticket");
        return toDTO(row);
      } catch (err) {
        throw translatePostgresError(err, { orgId: input.orgId, formId: input.formId });
      }
    },

    async findByKey(orgId, objectKey) {
      const [row] = await db
        .select()
        .from(formUploadTickets)
        .where(and(eq(formUploadTickets.orgId, orgId), eq(formUploadTickets.objectKey, objectKey)))
        .limit(1);
      return row ? toDTO(row) : null;
    },

    async findByAssetId(orgId, assetId) {
      const [row] = await db
        .select()
        .from(formUploadTickets)
        .where(and(eq(formUploadTickets.orgId, orgId), eq(formUploadTickets.assetId, assetId)))
        .orderBy(asc(formUploadTickets.createdAt))
        .limit(1);
      return row ? toDTO(row) : null;
    },

    async spend(orgId, objectKey, finalize: FinalizeUploadInput) {
      // The window is part of the condition: an expired ticket is not spendable even if its row still says pending,
      // so a leaked key cannot be redeemed after the five minutes the RFC promises.
      const [row] = await db
        .update(formUploadTickets)
        .set({
          status: "spent",
          spentAt: new Date(),
          sizeBytes: finalize.sizeBytes,
          contentHash: finalize.contentHash,
          assetId: finalize.assetId === "" ? null : finalize.assetId,
        })
        .where(
          and(
            eq(formUploadTickets.orgId, orgId),
            eq(formUploadTickets.objectKey, objectKey),
            inArray(formUploadTickets.status, ["pending", "available"]),
            gt(formUploadTickets.expiresAt, sql`now()`),
          ),
        )
        .returning();
      return row ? toDTO(row) : null;
    },

    async attachAsset(orgId, objectKey, assetId, finalObjectKey) {
      await db
        .update(formUploadTickets)
        .set({ assetId, finalObjectKey })
        .where(
          and(
            eq(formUploadTickets.orgId, orgId),
            eq(formUploadTickets.objectKey, objectKey),
            isNull(formUploadTickets.assetId),
          ),
        );
    },

    async markRejected(orgId, objectKey, reason) {
      await db
        .update(formUploadTickets)
        .set({ status: "rejected", rejectReason: reason })
        .where(
          and(
            eq(formUploadTickets.orgId, orgId),
            eq(formUploadTickets.objectKey, objectKey),
            inArray(formUploadTickets.status, ["pending", "available", "spent"]),
          ),
        );
    },

    async usedBytes(orgId) {
      const [row] = await db
        .select({
          bytes: sql<number>`coalesce(sum(${formUploadTickets.sizeBytes}), 0)::bigint`,
          files: sql<number>`count(*)::int`,
        })
        .from(formUploadTickets)
        .where(and(eq(formUploadTickets.orgId, orgId), eq(formUploadTickets.status, "spent")));
      return { bytes: Number(row?.bytes ?? 0), files: Number(row?.files ?? 0) };
    },

    async listExpired(now, limit) {
      const rows = await db
        .select()
        .from(formUploadTickets)
        .where(
          or(
            // A pending ticket whose window closed can never be spent: it is garbage, and any object behind it is
            // an orphan (a PUT without a finalize).
            and(
              inArray(formUploadTickets.status, ["pending", "available"]),
              lt(formUploadTickets.expiresAt, new Date(now.getTime() - EXPIRED_GRACE_MS)),
            ),
            // A rejected upload's row is garbage once its window closed too.
            and(
              eq(formUploadTickets.status, "rejected"),
              lt(formUploadTickets.expiresAt, new Date(now.getTime() - EXPIRED_GRACE_MS)),
            ),
          ),
        )
        .orderBy(asc(formUploadTickets.expiresAt))
        .limit(limit);
      return rows.map(toDTO);
    },

    async purgeExpired(now, limit) {
      // Only rows that can never become a reference: a *spent* ticket is the audit trail of an upload and is removed
      // by the submission's own purge (which also deletes the object).
      const ids = await db
        .select({ id: formUploadTickets.id })
        .from(formUploadTickets)
        .where(
          or(
            and(
              inArray(formUploadTickets.status, ["pending", "available"]),
              lt(formUploadTickets.expiresAt, new Date(now.getTime() - EXPIRED_GRACE_MS)),
            ),
            and(
              eq(formUploadTickets.status, "rejected"),
              lt(formUploadTickets.expiresAt, new Date(now.getTime() - EXPIRED_GRACE_MS)),
            ),
          ),
        )
        .limit(limit);
      if (ids.length === 0) return 0;
      const deleted = await db
        .delete(formUploadTickets)
        .where(
          inArray(
            formUploadTickets.id,
            ids.map((row) => row.id),
          ),
        )
        .returning({ id: formUploadTickets.id });
      return deleted.length;
    },
  };
}
