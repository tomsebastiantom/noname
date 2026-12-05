import { createHash, randomUUID } from "node:crypto";
import {
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_FILES,
  type FormDefinition,
  type FormField,
  type FormFileAnswer,
  MAX_FILE_BYTES,
  UPLOAD_TICKET_TTL_SECONDS,
} from "@noname/documents";
import { NotFoundError, ValidationError } from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";
import type { FormRateCounter, FormsService } from "./ports";

/**
 * Signed, single-use uploads (RFC-FORM-003 §3.2 / D1).
 *
 * A file never travels through the API body. The browser asks for a **ticket**, gets a presigned PUT scoped to one
 * object key, a byte ceiling, a MIME allowlist and five minutes, uploads straight to R2, and submits the key. The
 * submission stores an **asset reference**; the bytes stay in object storage.
 *
 * The four properties this file owns, and how each is actually enforced rather than promised:
 *
 * 1. **Single use** — the ticket is a row with a `status`; `spend()` is a conditional update, so two concurrent
 *    finalizes cannot both win.
 * 2. **Size is re-checked after the upload** — the declared length is signed into the PUT (`content-length`), so
 *    the bucket rejects a body of another size, and the object's `head` is compared to the ticket in `finalize`
 *    before the reference is accepted.
 * 3. **Storage mirrors tenancy** — `forms/{orgId}/{formId}/{fieldKey}/{ticketId}`. A cross-tenant read is a
 *    different key, which is a construction, not a policy someone can forget to apply.
 * 4. **Private by default** — there is no public URL. `signedDownload` mints a short-TTL GET only after the caller
 *    is proven to be an operator of that org, and it refuses a key whose ticket does not belong to the org.
 */

export const FORM_UPLOAD_PREFIX = "forms";

/** What a browser may upload unless the field says otherwise (images and documents, no executables). */
export const DEFAULT_ALLOWED_MIMES: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "application/pdf",
  "text/plain",
  "text/csv",
];

/** pending → spent at finalize; rejected when the bytes do not match the ticket; expired is swept. */
export type UploadTicketStatus = "pending" | "available" | "spent" | "rejected";

export interface UploadTicketDTO {
  id: string;
  orgId: string;
  formId: string;
  formVersion: number;
  fieldKey: string;
  objectKey: string;
  /** The original file name the browser declared, shown in the admin and stored on the reference. */
  fileName: string | null;
  maxBytes: number;
  declaredMime: string;
  declaredBytes: number;
  allowedMimes: string[];
  status: UploadTicketStatus;
  expiresAt: Date;
  spentAt: Date | null;
  sizeBytes: number | null;
  contentHash: string | null;
  assetId: string | null;
  /** `size_mismatch` / `mime_mismatch` when the bytes did not match the ticket. */
  rejectReason: string | null;
  createdAt: Date;
}

export interface NewUploadTicketInput {
  id: string;
  orgId: string;
  formId: string;
  formVersion: number;
  fieldKey: string;
  objectKey: string;
  fileName?: string | null;
  maxBytes: number;
  declaredMime: string;
  declaredBytes: number;
  allowedMimes: string[];
  expiresAt: Date;
  clientKey?: string | null;
  ipHash?: string | null;
}

export interface FinalizeUploadInput {
  sizeBytes: number;
  contentHash: string | null;
  assetId: string;
}

export interface FormUploadTicketRepository {
  create(input: NewUploadTicketInput): Promise<UploadTicketDTO>;
  findByKey(orgId: string, objectKey: string): Promise<UploadTicketDTO | null>;
  /** The admin's download path: a submission stores the asset id, the ticket knows which object it is. */
  findByAssetId(orgId: string, assetId: string): Promise<UploadTicketDTO | null>;
  /**
   * The single-use guarantee: an atomic `pending → spent` conditional update. Returns null when another finalize
   * already won the ticket (or it expired), which is what makes a leaked key buy exactly one upload.
   */
  spend(
    orgId: string,
    objectKey: string,
    finalize: FinalizeUploadInput,
  ): Promise<UploadTicketDTO | null>;
  markRejected(orgId: string, objectKey: string, reason: string): Promise<void>;
  /** Tickets whose window closed and that were never used. Returns the count removed. */
  purgeExpired(now: Date, limit: number): Promise<number>;
}

export interface ObjectHead {
  bytes: number | null;
  contentType: string | null;
  /** The SHA-256 the PUT declared via `x-amz-meta-sha256` (a claim, not a recomputation — see `finalize`). */
  declaredSha256: string | null;
}

/**
 * The object-storage port. Deliberately narrow: it can mint one presigned PUT, read metadata and a prefix, sign a
 * GET, and delete. There is no "unsigned URL for a private object" method, by construction.
 */
export interface FormUploadStorage {
  presignPut(input: {
    key: string;
    contentType: string;
    contentLength: number;
    declaredSha256: string;
    ttlSeconds: number;
    now?: Date;
  }): { url: string; expiresAt: string; ttlSeconds: number };
  head(key: string): Promise<ObjectHead | null>;
  /** The first bytes of an object, for the magic-byte check. */
  readPrefix(key: string, bytes: number): Promise<Buffer | null>;
  signedGet(key: string, ttlSeconds?: number): string;
  delete(key: string): Promise<void>;
}

/** The existing `asset` document service, narrowed to the one call finalize needs (no second asset table). */
export interface FormAssetDocumentWriter {
  create(
    orgId: string,
    input: {
      fileName: string;
      mimeType: string;
      fileSizeBytes: number;
      storageKey: string;
      hash?: string;
    },
  ): Promise<{ id: string }>;
}

export interface MintUploadTicketInput {
  formId: string;
  formVersion: number;
  fieldKey: string;
  fileName: string;
  mimeType: string;
  bytes: number;
  /** Hex SHA-256 the browser computed; signed into the PUT so the object carries the claim. */
  sha256?: string;
  clientKey?: string;
}

export interface UploadTicketGrant {
  uploadUrl: string;
  assetKey: string;
  expiresAt: string;
  maxBytes: number;
  allowedMimes: string[];
}

export interface FormUploadsService {
  mint(
    orgId: string,
    input: MintUploadTicketInput,
    context: { ipHash?: string },
  ): Promise<UploadTicketGrant>;
  /** Exchanges the claimed ticket keys for finalized references, or refuses. Called by the submit choke point. */
  finalize(
    orgId: string,
    input: {
      formId: string;
      formVersion: number;
      claims: Record<string, unknown>;
      definition: FormDefinition;
    },
  ): Promise<Record<string, FormFileAnswer>>;
  /** A short-TTL private download URL for an asset the caller's org owns. */
  signedDownload(
    orgId: string,
    input: { assetKey?: string; assetId?: string },
    ttlSeconds?: number,
  ): Promise<{ url: string; expiresAt: string; fileName: string | null }>;
  purgeExpired(limit?: number): Promise<number>;
}

/**
 * Magic-byte detection for the types we allow. Returns null when the bytes are not a type this table knows — the
 * caller then falls back to the declared type *only* for the text family, whose members have no signature.
 *
 * This is the "MIME is checked by content, not by the client" rule (§3.2 rule 5). It is a few lines because it
 * only has to stop the trivial spoof (`image/png` on a ZIP), not to be libmagic.
 */
export function sniffMime(prefix: Buffer): string | null {
  if (
    prefix.length >= 8 &&
    prefix.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return "image/png";
  }
  if (prefix.length >= 3 && prefix[0] === 0xff && prefix[1] === 0xd8 && prefix[2] === 0xff) {
    return "image/jpeg";
  }
  if (prefix.length >= 4 && prefix.subarray(0, 4).toString("latin1") === "GIF8") {
    return "image/gif";
  }
  if (
    prefix.length >= 12 &&
    prefix.subarray(0, 4).toString("latin1") === "RIFF" &&
    prefix.subarray(8, 12).toString("latin1") === "WEBP"
  ) {
    return "image/webp";
  }
  if (prefix.length >= 5 && prefix.subarray(0, 5).toString("latin1") === "%PDF-") {
    return "application/pdf";
  }
  // ZIP and its containers (docx/xlsx) — we do not accept them, but answering the truth lets finalize refuse
  // with "the bytes are application/zip, the ticket said image/png" instead of a generic mismatch.
  if (
    prefix.length >= 4 &&
    prefix[0] === 0x50 &&
    prefix[1] === 0x4b &&
    prefix[2] === 0x03 &&
    prefix[3] === 0x04
  ) {
    return "application/zip";
  }
  return null;
}

/** The text family has no signature: accept it when the bytes look like text (no NUL in the prefix). */
function looksLikeText(prefix: Buffer): boolean {
  for (const byte of prefix) if (byte === 0) return false;
  return true;
}

/** The field whose answers are file claims, or a validation error naming what the ticket request got wrong. */
function fileField(definition: FormDefinition, fieldKey: string): FormField {
  const field = definition.fields.find((candidate) => candidate.key === fieldKey);
  if (!field) throw new ValidationError("fieldKey", `'${fieldKey}' is not part of this form`);
  if (field.type !== "file") {
    throw new ValidationError("fieldKey", `'${fieldKey}' does not accept uploads`);
  }
  return field;
}

function sha256Hex(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function createFormUploadsService(deps: {
  forms: FormsService;
  tickets: FormUploadTicketRepository;
  storage: FormUploadStorage;
  /** The asset-document writer; absent means metadata is still recorded on the ticket, without a media row. */
  assets?: FormAssetDocumentWriter;
  counter?: FormRateCounter;
  now?: () => Date;
  ttlSeconds?: number;
  /** Tickets per tenant per minute. Uploads are the one unbounded cost, so this is on by default. */
  ticketsPerMinute?: number;
  maxFilesPerSubmission?: number;
}): FormUploadsService {
  const now = deps.now ?? (() => new Date());
  const ttlSeconds = Math.min(
    deps.ttlSeconds ?? UPLOAD_TICKET_TTL_SECONDS,
    UPLOAD_TICKET_TTL_SECONDS,
  );
  const ticketsPerMinute = deps.ticketsPerMinute ?? 60;
  const maxFiles = deps.maxFilesPerSubmission ?? DEFAULT_MAX_FILES;

  async function allow(key: string, limit: number, windowMs: number): Promise<boolean> {
    if (!deps.counter) return true;
    try {
      const windowIndex = Math.floor(now().getTime() / windowMs);
      const count = await deps.counter.increment(`${key}:${windowIndex}`, windowMs * 2);
      return count <= limit;
    } catch (cause) {
      noteSwallowed("forms.uploads.ticket-limit", cause);
      // Same rule as the submit bucket: a cache outage must not become a form outage.
      return true;
    }
  }

  return {
    async mint(orgId, input, context) {
      const allowed = await allow(`forms:ticket:${orgId}`, ticketsPerMinute, 60_000);
      if (!allowed) throw new ValidationError("upload", "too many uploads — try again in a minute");
      if (!Number.isInteger(input.bytes) || input.bytes <= 0) {
        throw new ValidationError("bytes", "a file must declare its size");
      }
      const snapshot = await deps.forms.resolveVersion(orgId, input.formId, input.formVersion);
      if (!snapshot) {
        throw new ValidationError(
          "formVersion",
          "this form changed since it was opened — reload the page and try again",
        );
      }
      const field = fileField(snapshot.definition, input.fieldKey);
      const ceiling = Math.min(field.file?.maxBytes ?? DEFAULT_MAX_FILE_BYTES, MAX_FILE_BYTES);
      if (input.bytes > ceiling) {
        throw new ValidationError("bytes", `files may be at most ${ceiling} bytes`);
      }
      const allowedMimes = field.file?.allowedMimes ?? [...DEFAULT_ALLOWED_MIMES];
      const mimeType = input.mimeType.trim().toLowerCase();
      if (!allowedMimes.includes(mimeType)) {
        throw new ValidationError("mimeType", `${mimeType} is not an accepted file type`);
      }
      if (input.sha256 !== undefined && !/^[0-9a-f]{64}$/.test(input.sha256)) {
        throw new ValidationError("sha256", "sha256 must be lowercase hex");
      }

      // The key is written before the URL is signed, and the URL is signed for exactly this key: the browser can
      // only ever write the object the ticket describes.
      const ticketId = randomUUID();
      const objectKey = `${FORM_UPLOAD_PREFIX}/${orgId}/${input.formId}/${input.fieldKey}/${ticketId}`;
      const expiresAt = new Date(now().getTime() + ttlSeconds * 1000);
      const declaredSha256 = input.sha256 ?? sha256Hex(Buffer.from(""));
      await deps.tickets.create({
        id: ticketId,
        orgId,
        formId: input.formId,
        formVersion: input.formVersion,
        fieldKey: input.fieldKey,
        objectKey,
        fileName: input.fileName ?? null,
        maxBytes: ceiling,
        declaredMime: mimeType,
        declaredBytes: input.bytes,
        allowedMimes,
        expiresAt,
        clientKey: input.clientKey ?? null,
        ipHash: context.ipHash ?? null,
      });

      const presigned = deps.storage.presignPut({
        key: objectKey,
        contentType: mimeType,
        contentLength: input.bytes,
        declaredSha256,
        ttlSeconds,
        now: now(),
      });
      return {
        uploadUrl: presigned.url,
        assetKey: objectKey,
        expiresAt: presigned.expiresAt,
        maxBytes: ceiling,
        allowedMimes,
      };
    },

    async finalize(orgId, input) {
      const out: Record<string, FormFileAnswer> = {};
      for (const [fieldKey, claim] of Object.entries(input.claims)) {
        const field = fileField(input.definition, fieldKey);
        const keys = readAssetKeys(claim);
        if (keys.length === 0) continue;
        const limit = field.constraints?.maxFiles ?? maxFiles;
        if (keys.length > limit) {
          throw new ValidationError("answers", `${fieldKey} accepts at most ${limit} files`);
        }
        const assets: FormFileAnswer["assets"] = [];
        for (const assetKey of keys) {
          assets.push(
            await finalizeOne(orgId, {
              assetKey,
              formId: input.formId,
              formVersion: input.formVersion,
              fieldKey,
            }),
          );
        }
        out[fieldKey] = { assets };
      }
      return out;
    },

    async signedDownload(orgId, input, ttlSeconds) {
      // Tenancy is the key prefix, so a key that is not under this org's prefix cannot be signed — and the ticket
      // row must exist, which is what stops a guessed key from being minted into a URL.
      const ticket =
        input.assetKey !== undefined
          ? input.assetKey.startsWith(`${FORM_UPLOAD_PREFIX}/${orgId}/`)
            ? await deps.tickets.findByKey(orgId, input.assetKey)
            : null
          : input.assetId !== undefined
            ? await deps.tickets.findByAssetId(orgId, input.assetId)
            : null;
      if (!ticket || ticket.status === "rejected" || ticket.status === "pending") {
        throw new NotFoundError("Asset", input.assetKey ?? input.assetId ?? "");
      }
      const ttl = ttlSeconds ?? DEFAULT_DOWNLOAD_TTL_SECONDS;
      return {
        url: deps.storage.signedGet(ticket.objectKey, ttl),
        expiresAt: new Date(now().getTime() + ttl * 1000).toISOString(),
        fileName: ticket.fileName ?? ticket.fieldKey,
      };
    },

    async purgeExpired(limit = 500) {
      return deps.tickets.purgeExpired(now(), limit);
    },
  };

  async function finalizeOne(
    orgId: string,
    input: { assetKey: string; formId: string; formVersion: number; fieldKey: string },
  ) {
    const ticket = await deps.tickets.findByKey(orgId, input.assetKey);
    if (!ticket)
      throw new ValidationError("answers", "an upload reference is unknown to this form");
    // The ticket is scoped to org + form + declared field key: a key from another form (or tenant) is not a
    // reference this submission may use, even though it exists.
    if (ticket.formId !== input.formId || ticket.fieldKey !== input.fieldKey) {
      throw new ValidationError("answers", "that upload belongs to a different question");
    }
    if (ticket.status !== "pending" && ticket.status !== "available") {
      throw new ValidationError("answers", "that upload was already used");
    }
    if (ticket.expiresAt.getTime() < now().getTime()) {
      throw new ValidationError("answers", "that upload expired — please upload the file again");
    }

    const head = await deps.storage.head(ticket.objectKey);
    if (!head || head.bytes === null) {
      throw new ValidationError("answers", "the file did not finish uploading — try again");
    }
    // Size: what arrived versus what the ticket declared (the PUT's signed content-length makes a different body
    // fail at the bucket; this catches the emulator, a retried PUT and a header-less upload).
    if (head.bytes !== ticket.declaredBytes || head.bytes > ticket.maxBytes) {
      await deps.tickets.markRejected(orgId, ticket.objectKey, "size_mismatch");
      throw new ValidationError("answers", "the uploaded file's size does not match the ticket");
    }
    // Type: the bytes, not the claim.
    const prefix = (await deps.storage.readPrefix(ticket.objectKey, 512)) ?? Buffer.alloc(0);
    const sniffed = sniffMime(prefix);
    const declaredFamily = ticket.declaredMime.split("/")[0] ?? "";
    const contentOk = sniffed
      ? sniffed === ticket.declaredMime
      : declaredFamily === "text" && looksLikeText(prefix);
    if (!contentOk || !ticket.allowedMimes.includes(ticket.declaredMime)) {
      await deps.tickets.markRejected(orgId, ticket.objectKey, "mime_mismatch");
      throw new ValidationError(
        "answers",
        `the uploaded bytes are ${sniffed ?? "not a recognised type"}, the ticket said ${ticket.declaredMime}`,
      );
    }

    let assetId = ticket.assetId;
    if (!assetId) {
      if (!deps.assets) {
        // No media row in this composition: the reference is still valid, it just has no asset document to hang
        // retention and the media admin on. Refusing is worse than recording it without one.
        assetId = ticket.objectKey;
      } else {
        const created = await deps.assets.create(orgId, {
          fileName: ticket.fileName ?? ticket.fieldKey,
          mimeType: ticket.declaredMime,
          fileSizeBytes: head.bytes,
          storageKey: ticket.objectKey,
          ...(head.declaredSha256 ? { hash: head.declaredSha256 } : {}),
        });
        assetId = created.id;
      }
    }

    const spent = await deps.tickets.spend(orgId, ticket.objectKey, {
      sizeBytes: head.bytes,
      contentHash: head.declaredSha256 ?? null,
      assetId,
    });
    // Lost the race: another finalize spent this ticket between the read and the update. The first reference wins;
    // a second submission must not point at a file the first one consumed.
    if (!spent) throw new ValidationError("answers", "that upload was already used");

    return {
      assetId,
      fileName: ticket.fileName ?? ticket.fieldKey,
      mimeType: ticket.declaredMime,
      bytes: head.bytes,
    };
  }
}

/** A claim is `{assets:[{assetKey}]}`; anything else is not a reference this server will resolve. */
function readAssetKeys(claim: unknown): string[] {
  if (typeof claim !== "object" || claim === null) return [];
  const assets = (claim as { assets?: unknown }).assets;
  if (!Array.isArray(assets)) return [];
  const keys: string[] = [];
  for (const item of assets) {
    if (typeof item !== "object" || item === null) continue;
    const key = (item as { assetKey?: unknown }).assetKey;
    if (typeof key === "string" && key.trim() !== "" && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

/** A stored reference the export/admin surfaces can render without another lookup. */
export function assetReferenceSummary(answer: FormFileAnswer | undefined): string {
  if (!answer) return "";
  return answer.assets.map((asset) => asset.fileName).join(", ");
}

/** Download URLs are short-lived by design: the revocation latency is the TTL (RFC-FORM-003 §3.2 rule 4). */
export const DEFAULT_DOWNLOAD_TTL_SECONDS = 300;
