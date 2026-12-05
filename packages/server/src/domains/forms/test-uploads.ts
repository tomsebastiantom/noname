import { randomUUID } from "node:crypto";
import type {
  FinalizeUploadInput,
  FormUploadStorage,
  FormUploadTicketRepository,
  NewUploadTicketInput,
  ObjectHead,
  UploadTicketDTO,
} from "./uploads";

/**
 * Purpose-built in-memory fakes for the upload tests.
 *
 * The ticket repository mirrors the SQL adapter's **single-use** rule with the same shape: `spend` returns null when
 * another finalize already won the ticket, so a test that asserts "a leaked key buys one upload" is asserting the
 * real contract rather than a mock's convenience.
 */

export function memoryUploadTickets(): FormUploadTicketRepository & { rows: UploadTicketDTO[] } {
  const rows: UploadTicketDTO[] = [];

  function toDTO(input: NewUploadTicketInput): UploadTicketDTO {
    return {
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
      status: "pending",
      expiresAt: input.expiresAt,
      spentAt: null,
      sizeBytes: null,
      contentHash: null,
      assetId: null,
      rejectReason: null,
      createdAt: new Date(),
    };
  }

  return {
    rows,
    async create(input) {
      const row = toDTO(input);
      rows.push(row);
      return row;
    },
    async findByKey(orgId, objectKey) {
      return rows.find((row) => row.orgId === orgId && row.objectKey === objectKey) ?? null;
    },
    async findByAssetId(orgId, assetId) {
      return rows.find((row) => row.orgId === orgId && row.assetId === assetId) ?? null;
    },
    async spend(orgId, objectKey, finalize: FinalizeUploadInput) {
      const row = rows.find((item) => item.orgId === orgId && item.objectKey === objectKey);
      if (!row || (row.status !== "pending" && row.status !== "available")) return null;
      row.status = "spent";
      row.spentAt = new Date();
      row.sizeBytes = finalize.sizeBytes;
      row.contentHash = finalize.contentHash;
      row.assetId = finalize.assetId;
      return row;
    },
    async markRejected(orgId, objectKey, reason) {
      const row = rows.find((item) => item.orgId === orgId && item.objectKey === objectKey);
      if (!row) return;
      row.status = "rejected";
      row.rejectReason = reason;
    },
    async purgeExpired(now) {
      const before = rows.length;
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        const row = rows[index];
        if (!row) continue;
        if (row.status === "pending" && row.expiresAt < now) rows.splice(index, 1);
      }
      return before - rows.length;
    },
  };
}

export interface FakeUploadStorage extends FormUploadStorage {
  /** What the bucket holds: key → bytes. The test writes what the browser "uploaded". */
  objects: Map<string, { bytes: Buffer; contentType: string; sha256: string | null }>;
  presigned: Array<{
    key: string;
    contentType: string;
    contentLength: number;
    declaredSha256: string;
    ttlSeconds: number;
  }>;
}

export function fakeUploadStorage(options: { now?: () => Date } = {}): FakeUploadStorage {
  const objects: FakeUploadStorage["objects"] = new Map();
  const presigned: FakeUploadStorage["presigned"] = [];
  const clock = options.now ?? (() => new Date());
  return {
    objects,
    presigned,
    presignPut(input) {
      presigned.push(input);
      const expiresAt = new Date(clock().getTime() + input.ttlSeconds * 1000).toISOString();
      return {
        url: `https://r2.test/${input.key}?X-Amz-Expires=${input.ttlSeconds}`,
        expiresAt,
        ttlSeconds: input.ttlSeconds,
      };
    },
    async head(key): Promise<ObjectHead | null> {
      const object = objects.get(key);
      if (!object) return null;
      return {
        bytes: object.bytes.length,
        contentType: object.contentType,
        declaredSha256: object.sha256,
      };
    },
    async readPrefix(key, bytes) {
      const object = objects.get(key);
      if (!object) return null;
      return object.bytes.subarray(0, bytes);
    },
    signedGet(key, ttlSeconds) {
      return `https://r2.test/${key}?signed=${ttlSeconds ?? 300}`;
    },
    async delete(key) {
      objects.delete(key);
    },
  };
}

/** A tiny fake asset-document writer: one row per finalized object, with the same fields the real one takes. */
export function memoryAssetDocuments(): {
  rows: Array<{ id: string; orgId: string; storageKey: string; fileName: string }>;
  create(
    orgId: string,
    input: { fileName: string; mimeType: string; fileSizeBytes: number; storageKey: string },
  ): Promise<{ id: string }>;
} {
  const rows: Array<{ id: string; orgId: string; storageKey: string; fileName: string }> = [];
  return {
    rows,
    async create(orgId, input) {
      const id = randomUUID();
      rows.push({ id, orgId, storageKey: input.storageKey, fileName: input.fileName });
      return { id };
    },
  };
}

/** PNG magic bytes followed by filler, so `sniffMime` sees an image and the head sees a size. */
export function pngBytes(size = 64): Buffer {
  const bytes = Buffer.alloc(Math.max(size, 8), 0x41);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes, 0);
  return bytes;
}

/** A ZIP's magic bytes — the trivial spoof the content check exists to stop. */
export function zipBytes(size = 64): Buffer {
  const bytes = Buffer.alloc(Math.max(size, 4), 0x42);
  Buffer.from([0x50, 0x4b, 0x03, 0x04]).copy(bytes, 0);
  return bytes;
}
