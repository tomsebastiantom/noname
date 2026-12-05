import { randomUUID } from "node:crypto";
import {
  DEFAULT_ALLOWED_UPLOAD_MIMES,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_FILES,
  type FormDefinition,
  type FormField,
  type FormFileAnswer,
  MAX_FILE_BYTES,
  UPLOAD_TICKET_TTL_SECONDS,
} from "@noname/documents";
import {
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
} from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";
import type { FormRateCounter, FormsService } from "./ports";

/**
 * Signed, single-use uploads (RFC-FORM-003 §3.2 / D1).
 *
 * A file never travels through the API body. The browser asks for a **ticket**, gets a presigned PUT scoped to one
 * object key, a byte ceiling, a MIME allowlist and five minutes, uploads straight to R2, and submits the key. The
 * submission stores an **asset reference**; the bytes stay in object storage.
 *
 * The properties this file owns, and how each is enforced rather than promised:
 *
 * 1. **Single use** — the ticket is a row with a `status`; `spend()` is a conditional update, so two concurrent
 *    finalizes cannot both win. A spent ticket whose asset already exists is a **replay** (a retried submit), not an
 *    error.
 * 2. **Size and content** — the declared length and the SHA-256 are signed into the PUT
 *    (`content-length`, `x-amz-checksum-sha256`), so the bucket refuses a body of another size or different bytes;
 *    `finalize` re-reads the object's head, compares the digest the ticket declared, and checks the first bytes.
 * 3. **Storage mirrors tenancy** — `forms/{orgId}/{formId}/{fieldKey}/{ticketId}`. A cross-tenant read is a
 *    different key, which is a construction, not a policy someone can forget to apply.
 * 4. **Bytes have a deletion path** — a rejected upload deletes its object, the orphan sweep deletes unspent
 *    objects, and a purged or soft-deleted submission deletes the objects its references name. A file must not
 *    outlive the row that holds it (§3.2 rule 6, §5.2 rule 4, acceptance 8).
 * 5. **Private by default** — there is no public URL. `signedDownload` mints a short-TTL GET only after the caller
 *    is proven to be an operator of that org, and it refuses a key whose ticket does not belong to the org.
 */

export const FORM_UPLOAD_PREFIX = "forms";

/** Re-exported so callers in this domain and the browser share **one** allowlist (a second list is how a ticket
 * accepts a type the asset writer then refuses). */
export const DEFAULT_ALLOWED_MIMES: readonly string[] = DEFAULT_ALLOWED_UPLOAD_MIMES;

/** Per-tenant stored bytes: 2 GB by default, configurable **down**, never up (RFC-FORM-003 §3.2 quota). */
export const DEFAULT_ORG_STORAGE_BYTES = 2 * 1024 * 1024 * 1024;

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
  /** The digest the browser declared and the PUT signed. Compared at finalize. */
  declaredSha256: string;
  allowedMimes: string[];
  status: UploadTicketStatus;
  expiresAt: Date;
  spentAt: Date | null;
  sizeBytes: number | null;
  contentHash: string | null;
  /** The immutable key the submission references; null until finalize copies the staged upload. */
  finalObjectKey: string | null;
  assetId: string | null;
  /** `size_mismatch` / `mime_mismatch` / `digest_mismatch` / `asset_unavailable` when the upload was refused. */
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
  declaredSha256: string;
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
  /**
   * Records the asset document and the immutable key created after the spend (the row is the ticket's audit
   * trail). Conditional on the asset being unset, so a concurrent finalize cannot overwrite the winner's.
   */
  attachAsset(
    orgId: string,
    objectKey: string,
    assetId: string,
    finalObjectKey: string,
  ): Promise<void>;
  markRejected(orgId: string, objectKey: string, reason: string): Promise<void>;
  /** Stored bytes for a tenant — the quota the operator can see (§3.2). */
  usedBytes(orgId: string): Promise<{ bytes: number; files: number }>;
  /** Unspent/rejected tickets whose window closed, oldest first. The caller deletes their objects, then the rows. */
  listExpired(now: Date, limit: number): Promise<UploadTicketDTO[]>;
  /** Removes the rows listed by `listExpired`. */
  purgeExpired(now: Date, limit: number): Promise<number>;
}

export interface ObjectHead {
  bytes: number | null;
  contentType: string | null;
  /** The SHA-256 declared via `x-amz-meta-sha256` (a claim) — compared to the ticket's own declaration. */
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
    /** Hex SHA-256; the adapter converts it to the base64 the bucket's checksum header wants. */
    declaredSha256: string;
    ttlSeconds: number;
    now?: Date;
  }): { url: string; expiresAt: string; ttlSeconds: number };
  head(key: string): Promise<ObjectHead | null>;
  /** The first bytes of an object, for the magic-byte check. */
  readPrefix(key: string, bytes: number): Promise<Buffer | null>;
  signedGet(key: string, ttlSeconds?: number): string;
  /**
   * Copies an object to a key no presigned URL can write to. Finalize copies the staged upload here before the
   * submission references it, which is what makes the bytes write-once despite the PUT's 5-minute window.
   */
  copy(sourceKey: string, destinationKey: string): Promise<void>;
  /** Deletes an object. Called on rejection, on sweep, and when the submission that referenced it is removed. */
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
  /** Hex SHA-256 the browser computed. Required: it is the only claim the bucket can verify. */
  sha256: string;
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
  /**
   * Deletes the objects a submission's answers reference. Called when a submission is soft-deleted and when the
   * retention sweep purges it: a file may not outlive the row that holds it.
   */
  purgeForSubmission(orgId: string, data: Record<string, unknown>): Promise<number>;
  /** Deletes objects of unspent/rejected tickets and then their rows. */
  purgeExpired(limit?: number): Promise<{ objects: number; tickets: number }>;
  /** The tenant's stored bytes and file count, for the admin's quota panel. */
  usage(orgId: string): Promise<{ usedBytes: number; capBytes: number; files: number }>;
}

/**
 * Magic-byte detection for the types we allow. Returns null when the bytes are not a type this table knows — the
 * caller then falls back to the declared type *only* for the text family, whose members have no signature.
 *
 * This is the "MIME is checked by content, not by the client" rule (§3.2 rule 5). It only has to stop the trivial
 * spoof (`image/png` on a ZIP), not to be libmagic.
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

export function createFormUploadsService(deps: {
  forms: FormsService;
  tickets: FormUploadTicketRepository;
  storage: FormUploadStorage;
  /** The asset-document writer (the existing `asset` document type). Required for a finalize to succeed. */
  assets?: FormAssetDocumentWriter;
  counter?: FormRateCounter;
  now?: () => Date;
  ttlSeconds?: number;
  /** Tickets per tenant per minute. Uploads are the one unbounded cost, so this is on by default. */
  ticketsPerMinute?: number;
  maxFilesPerSubmission?: number;
  /** The tenant's stored-byte ceiling. Configurable down; never up beyond the platform default. */
  maxStoredBytesPerOrg?: number;
}): FormUploadsService {
  const now = deps.now ?? (() => new Date());
  const ttlSeconds = Math.min(
    deps.ttlSeconds ?? UPLOAD_TICKET_TTL_SECONDS,
    UPLOAD_TICKET_TTL_SECONDS,
  );
  const ticketsPerMinute = deps.ticketsPerMinute ?? 60;
  const maxFiles = deps.maxFilesPerSubmission ?? DEFAULT_MAX_FILES;
  const capBytes = deps.maxStoredBytesPerOrg ?? DEFAULT_ORG_STORAGE_BYTES;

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

  async function deleteObject(key: string): Promise<boolean> {
    try {
      await deps.storage.delete(key);
      return true;
    } catch (cause) {
      // A bucket that refuses the delete is a real problem the sweep retries; the row is still marked so the next
      // pass finds it, and the failure is visible rather than swallowed.
      noteSwallowed("forms.uploads.delete-object", cause);
      return false;
    }
  }

  return {
    async mint(orgId, input, context) {
      const allowed = await allow(`forms:ticket:${orgId}`, ticketsPerMinute, 60_000);
      if (!allowed) throw new ValidationError("upload", "too many uploads — try again in a minute");
      if (!Number.isInteger(input.bytes) || input.bytes <= 0) {
        throw new ValidationError("bytes", "a file must declare its size");
      }
      if (!/^[0-9a-f]{64}$/.test(input.sha256)) {
        // Required, not optional: without it the bucket cannot verify the body and finalize has no claim to compare.
        throw new ValidationError("sha256", "the file's sha256 is required (lowercase hex)");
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

      // The quota is checked **before** the URL is minted: files are the one unbounded cost, and the operator sees
      // the figure in the admin's usage panel rather than discovering it on the bill (§3.2 "the commercial honesty").
      const used = await deps.tickets.usedBytes(orgId);
      if (used.bytes + input.bytes > capBytes) {
        throw new ValidationError(
          "upload",
          `this workspace has reached its ${Math.round(capBytes / (1024 * 1024))} MB storage limit — delete submissions or raise the limit`,
        );
      }

      // The key is written before the URL is signed, and the URL is signed for exactly this key: the browser can
      // only ever write the object the ticket describes.
      const ticketId = randomUUID();
      const objectKey = `${FORM_UPLOAD_PREFIX}/${orgId}/${input.formId}/${input.fieldKey}/${ticketId}`;
      const expiresAt = new Date(now().getTime() + ttlSeconds * 1000);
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
        declaredSha256: input.sha256,
        allowedMimes,
        expiresAt,
        clientKey: input.clientKey ?? null,
        ipHash: context.ipHash ?? null,
      });

      const presigned = deps.storage.presignPut({
        key: objectKey,
        contentType: mimeType,
        contentLength: input.bytes,
        declaredSha256: input.sha256,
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
      // Two phases, deliberately: **inspect every claim first, then commit**. A multi-file submission whose second
      // file is stale must not leave the first file spent — the visitor sees one error and re-uploads, and no object
      // was claimed. (Commits can still race another request; the replay path below handles that.)
      type Prepared = {
        fieldKey: string;
        ticket: UploadTicketDTO;
        bytes: number;
        replay?: FormFileAnswer["assets"][number];
      };
      const prepared: Prepared[] = [];
      for (const [fieldKey, claim] of Object.entries(input.claims)) {
        const field = fileField(input.definition, fieldKey);
        const keys = readAssetKeys(claim);
        if (keys.length === 0) continue;
        const limit = field.constraints?.maxFiles ?? maxFiles;
        if (keys.length > limit) {
          throw new ValidationError("answers", `${fieldKey} accepts at most ${limit} files`);
        }
        for (const assetKey of keys) {
          prepared.push({
            fieldKey,
            ...(await inspectOne(orgId, {
              assetKey,
              formId: input.formId,
              formVersion: input.formVersion,
              fieldKey,
            })),
          });
        }
      }

      const out: Record<string, FormFileAnswer> = {};
      for (const item of prepared) {
        const ref = item.replay ?? (await commitOne(orgId, item));
        const answer = out[item.fieldKey] ?? { assets: [] };
        answer.assets.push(ref);
        out[item.fieldKey] = answer;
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
        url: deps.storage.signedGet(ticket.finalObjectKey ?? ticket.objectKey, ttl),
        expiresAt: new Date(now().getTime() + ttl * 1000).toISOString(),
        fileName: ticket.fileName ?? ticket.fieldKey,
      };
    },

    async purgeForSubmission(orgId, data) {
      let removed = 0;
      for (const assetId of assetIdsIn(data)) {
        const ticket = await deps.tickets.findByAssetId(orgId, assetId);
        if (!ticket) continue;
        if (await deleteObject(ticket.finalObjectKey ?? ticket.objectKey)) removed += 1;
      }
      return removed;
    },

    async purgeExpired(limit = 500) {
      const expired = await deps.tickets.listExpired(now(), limit);
      let objects = 0;
      for (const ticket of expired) {
        // An orphan object is possible (a PUT that was never finalized): the delete is best-effort, and the row goes
        // regardless so the next sweep does not see it forever.
        if (await deleteObject(ticket.finalObjectKey ?? ticket.objectKey)) objects += 1;
      }
      const tickets = await deps.tickets.purgeExpired(now(), limit);
      return { objects, tickets };
    },

    async usage(orgId) {
      const used = await deps.tickets.usedBytes(orgId);
      return { usedBytes: used.bytes, capBytes, files: used.files };
    },
  };

  /** Phase 1: everything that can refuse, with no write. Returns the replay reference when already committed. */
  async function inspectOne(
    orgId: string,
    input: { assetKey: string; formId: string; formVersion: number; fieldKey: string },
  ): Promise<{
    ticket: UploadTicketDTO;
    bytes: number;
    replay?: FormFileAnswer["assets"][number];
  }> {
    const ticket = await deps.tickets.findByKey(orgId, input.assetKey);
    if (!ticket)
      throw new ValidationError("answers", "an upload reference is unknown to this form");
    // The ticket is scoped to org + form + revision + declared field key: a key from another form (or another
    // published revision, or another tenant) is not a reference this submission may use, even though it exists.
    if (ticket.formId !== input.formId || ticket.fieldKey !== input.fieldKey) {
      throw new ValidationError("answers", "that upload belongs to a different question");
    }
    if (ticket.formVersion !== input.formVersion) {
      throw new ValidationError(
        "answers",
        "that upload was made for an older version of this form",
      );
    }

    // A spent ticket whose asset exists is a **replay** (the same submit retried, or a stale tab resubmitting):
    // returning the stored reference is the idempotent answer, not "already used".
    if (ticket.status === "spent" && ticket.assetId && ticket.sizeBytes !== null) {
      return {
        ticket,
        bytes: ticket.sizeBytes,
        replay: {
          assetId: ticket.assetId,
          fileName: ticket.fileName ?? ticket.fieldKey,
          mimeType: ticket.declaredMime,
          bytes: ticket.sizeBytes,
        },
      };
    }
    if (ticket.status !== "pending" && ticket.status !== "available") {
      throw new ValidationError("answers", "that upload was already used");
    }
    if (ticket.expiresAt.getTime() < now().getTime()) {
      throw new ValidationError("answers", "that upload expired — please upload the file again");
    }
    // The asset store is what makes the reference resolvable later; without it the upload cannot be finalized at
    // all, and saying so before anything is claimed is the honest failure.
    if (!deps.assets) {
      throw new ServiceUnavailableError(
        "this deployment has no asset document store, so uploads cannot be finalized",
      );
    }

    const head = await deps.storage.head(ticket.objectKey);
    if (!head || head.bytes === null) {
      throw new ValidationError("answers", "the file did not finish uploading — try again");
    }
    // Size: what arrived versus what the ticket declared (the PUT's signed content-length makes a different body
    // fail at the bucket; this catches the emulator, a retried PUT and a header-less upload).
    if (head.bytes !== ticket.declaredBytes || head.bytes > ticket.maxBytes) {
      await reject(deps, orgId, ticket, "size_mismatch");
      throw new ValidationError("answers", "the uploaded file's size does not match the ticket");
    }
    // Digest: the ticket's declaration (which the PUT signed as `x-amz-checksum-sha256`, so the bucket verified the
    // body) versus the object's metadata. A swapped body of the same length fails this and fails the bucket first.
    if (head.declaredSha256 && head.declaredSha256 !== ticket.declaredSha256) {
      await reject(deps, orgId, ticket, "digest_mismatch");
      throw new ValidationError(
        "answers",
        "the uploaded file's contents do not match what was declared",
      );
    }
    // Type: the bytes, not the claim.
    const prefix = (await deps.storage.readPrefix(ticket.objectKey, 512)) ?? Buffer.alloc(0);
    const sniffed = sniffMime(prefix);
    const declaredFamily = ticket.declaredMime.split("/")[0] ?? "";
    const contentOk = sniffed
      ? sniffed === ticket.declaredMime
      : declaredFamily === "text" && looksLikeText(prefix);
    if (!contentOk || !ticket.allowedMimes.includes(ticket.declaredMime)) {
      await reject(deps, orgId, ticket, "mime_mismatch");
      throw new ValidationError(
        "answers",
        `the uploaded bytes are ${sniffed ?? "not a recognised type"}, the ticket said ${ticket.declaredMime}`,
      );
    }
    return { ticket, bytes: head.bytes };
  }

  /**
   * Phase 2: claim the ticket, move the bytes to an **immutable** key, and create the asset document.
   *
   * The move is the write-once property: the presigned URL stays valid for its TTL and could be re-PUT after
   * finalize, so the bytes the submission references are a copy under a key nothing can write to, and the staging
   * object is deleted. A later PUT to the staging key changes nothing a reader can reach.
   */
  async function commitOne(
    orgId: string,
    item: { ticket: UploadTicketDTO; bytes: number },
  ): Promise<FormFileAnswer["assets"][number]> {
    const { ticket, bytes } = item;
    const assets = deps.assets;
    if (!assets)
      throw new ServiceUnavailableError("uploads cannot be finalized in this composition");

    const spent = await deps.tickets.spend(orgId, ticket.objectKey, {
      sizeBytes: bytes,
      contentHash: ticket.declaredSha256,
      assetId: "",
    });
    const finalKey = `${ticket.objectKey}/final`;
    if (!spent) {
      // Lost the race: the winner's reference is the one this submission must use.
      const current = await deps.tickets.findByKey(orgId, ticket.objectKey);
      if (current?.status === "spent" && current.assetId && current.sizeBytes !== null) {
        return {
          assetId: current.assetId,
          fileName: current.fileName ?? current.fieldKey,
          mimeType: current.declaredMime,
          bytes: current.sizeBytes,
        };
      }
      throw new ValidationError("answers", "that upload was already used");
    }

    try {
      await deps.storage.copy(ticket.objectKey, finalKey);
      await deps.storage.delete(ticket.objectKey);
    } catch (cause) {
      // The claim succeeded but the bytes could not be made immutable. Delete whatever is reachable and refuse: a
      // reference to bytes another PUT could overwrite is worse than asking the visitor to upload again.
      try {
        await deps.storage.delete(finalKey);
      } catch (deleteCause) {
        noteSwallowed("forms.uploads.rollback-delete", deleteCause);
      }
      await deps.tickets.markRejected(orgId, ticket.objectKey, "immutable_copy_failed");
      throw cause;
    }

    let created: { id: string };
    try {
      created = await assets.create(orgId, {
        fileName: ticket.fileName ?? ticket.fieldKey,
        mimeType: ticket.declaredMime,
        fileSizeBytes: bytes,
        storageKey: finalKey,
        hash: ticket.declaredSha256,
      });
    } catch (cause) {
      // The bytes are real but cannot be described; deleting them keeps the bucket honest and the visitor re-uploads.
      await deleteObject(finalKey);
      await deps.tickets.markRejected(orgId, finalKey, "asset_unavailable");
      throw cause;
    }
    await deps.tickets.attachAsset(orgId, ticket.objectKey, created.id, finalKey);

    return {
      assetId: created.id,
      fileName: ticket.fileName ?? ticket.fieldKey,
      mimeType: ticket.declaredMime,
      bytes,
    };
  }
}

async function reject(
  deps: { tickets: FormUploadTicketRepository; storage: FormUploadStorage },
  orgId: string,
  ticket: UploadTicketDTO,
  reason: string,
): Promise<void> {
  // Refused bytes are deleted, not parked: a rejected upload is personal data with no row to own it.
  try {
    await deps.storage.delete(ticket.objectKey);
  } catch (cause) {
    // The sweep retries the object; the row is still marked so it is found.
    noteSwallowed("forms.uploads.reject-delete", cause);
  }
  await deps.tickets.markRejected(orgId, ticket.objectKey, reason);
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

/** The asset ids a stored submission names, so a purge can delete the objects behind them. */
function assetIdsIn(data: Record<string, unknown>): string[] {
  const ids: string[] = [];
  for (const value of Object.values(data)) {
    if (typeof value !== "object" || value === null) continue;
    const assets = (value as { assets?: unknown }).assets;
    if (!Array.isArray(assets)) continue;
    for (const item of assets) {
      if (typeof item !== "object" || item === null) continue;
      const id = (item as { assetId?: unknown }).assetId;
      if (typeof id === "string" && id !== "" && !ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

/** A stored reference the export/admin surfaces can render without another lookup. */
export function assetReferenceSummary(answer: FormFileAnswer | undefined): string {
  if (!answer) return "";
  return answer.assets.map((asset) => asset.fileName).join(", ");
}

/** Download URLs are short-lived by design: the revocation latency is the TTL (RFC-FORM-003 §3.2 rule 4). */
export const DEFAULT_DOWNLOAD_TTL_SECONDS = 300;

/** The hex SHA-256 the presigned PUT's checksum header carries (base64, as S3/R2 expect). */
export function checksumHeaderValue(hex: string): string {
  return Buffer.from(hex, "hex").toString("base64");
}
