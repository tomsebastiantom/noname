import { and, desc, eq, inArray, isNull, lt, or } from "drizzle-orm";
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

/** Unused-ticket grace: a spent ticket is history (it is the audit trail of an upload); a pending one is garbage. */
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
    allowedMimes: row.allowedMimes,
    status: row.status as UploadTicketStatus,
    expiresAt: row.expiresAt,
    spentAt: row.spentAt,
    sizeBytes: row.sizeBytes,
    contentHash: row.contentHash,
    assetId: row.assetId,
    rejectReason: row.rejectReason,
    createdAt: row.createdAt,
  };
}

/**
 * Postgres repository for `form_upload_tickets` (RFC-FORM-003 §3.2).
 *
 * `spend` is the single-use guarantee and it is **one conditional update**, not a read-then-write: two finalizes
 * racing for the same ticket cannot both see `pending`. The winner records what actually arrived (size, hash,
 * asset), which is the audit trail a later malware scanner would extend.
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
        .orderBy(desc(formUploadTickets.createdAt))
        .limit(1);
      return row ? toDTO(row) : null;
    },

    async spend(orgId, objectKey, finalize: FinalizeUploadInput) {
      const [row] = await db
        .update(formUploadTickets)
        .set({
          status: "spent",
          spentAt: new Date(),
          sizeBytes: finalize.sizeBytes,
          contentHash: finalize.contentHash,
          assetId: finalize.assetId,
        })
        .where(
          and(
            eq(formUploadTickets.orgId, orgId),
            eq(formUploadTickets.objectKey, objectKey),
            inArray(formUploadTickets.status, ["pending", "available"]),
          ),
        )
        .returning();
      return row ? toDTO(row) : null;
    },

    async markRejected(orgId, objectKey, reason) {
      await db
        .update(formUploadTickets)
        .set({ status: "rejected", rejectReason: reason })
        .where(
          and(
            eq(formUploadTickets.orgId, orgId),
            eq(formUploadTickets.objectKey, objectKey),
            inArray(formUploadTickets.status, ["pending", "available"]),
          ),
        );
    },

    async purgeExpired(now, limit) {
      const ids = await db
        .select({ id: formUploadTickets.id })
        .from(formUploadTickets)
        .where(
          or(
            // A pending ticket whose window closed can never be spent: it is garbage, not history.
            and(
              eq(formUploadTickets.status, "pending"),
              lt(formUploadTickets.expiresAt, new Date(now.getTime() - EXPIRED_GRACE_MS)),
            ),
            // A rejected ticket is garbage once its window has closed as well.
            and(
              eq(formUploadTickets.status, "rejected"),
              lt(formUploadTickets.expiresAt, new Date(now.getTime() - EXPIRED_GRACE_MS)),
            ),
            // A spent ticket is kept as the audit trail of an upload; an *unspent* orphan (never finalized) is not.
            and(
              isNull(formUploadTickets.assetId),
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
