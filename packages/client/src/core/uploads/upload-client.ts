/**
 * The shared upload rules (RFC-FORM-003 §3.2 / D1): the form upload ordering plus the pure policy/digest helpers.
 *
 * The bytes never touch our API: the browser asks for a ticket, PUTs straight to object storage with the ticket's
 * URL, and submits the **key**. This module is the ordering that makes that safe, and it is DOM-free on purpose so
 * the rules can be tested without a browser:
 *
 *   1. check the file against the *published* policy (size, declared type) before asking for anything;
 *   2. compute the digest the ticket will sign (WebCrypto sha256 — the browser's only cheap truth about the bytes);
 *   3. ask for the ticket (server-side: tenancy, quota, single use);
 *   4. PUT with `Content-Type` and `x-amz-meta-sha256` — both are **signed** into the URL, so a body of another
 *      size or a type swapped after the ticket was minted fails at the bucket, not at our API;
 *   5. hand back the key, which is what the submission stores.
 *
 * The ticket request and raw storage PUT are injected as an `UploadTransport`: production callers use
 * `core/uploads/form/form-ticket-transport.ts` (catalog action + the sole raw-fetch module in
 * `core/uploads/form/storage-put.ts`). The PUT is a browser-to-storage transport step, not persisted action/state
 * data; the media upload path is different and proxies its runtime `File` through an API action instead.
 *
 * A client-side check is a courtesy, never the authority: `finalize` re-reads the object's head and first bytes.
 */

import type {
  FormUploadFailure,
  UploadFileLike,
  UploadOutcome,
  UploadPolicy,
  UploadTicketGrantLike,
  UploadTransport,
} from "./upload-contract";

export type {
  ContentUploadFailure,
  FormUploadFailure,
  UploadFailure,
  UploadFailureCode,
  UploadFileLike,
  UploadOutcome,
  UploadPolicy,
  UploadTicketAsk,
  UploadTicketGrantLike,
  UploadTransport,
} from "./upload-contract";

/** The courtesy check, in the order that avoids a pointless network call. */
export function checkUploadFile(
  file: Pick<UploadFileLike, "name" | "size" | "type">,
  policy: UploadPolicy,
): FormUploadFailure | null {
  if (file.size <= 0) {
    return { code: "too_large", reason: "empty" };
  }
  if (file.size > policy.maxBytes) {
    return { code: "too_large", reason: "limit", maxBytes: policy.maxBytes };
  }
  const type = file.type.trim().toLowerCase();
  if (type === "" || !policy.allowedMimes.includes(type)) {
    return {
      code: "type_not_allowed",
      type,
      allowedMimes: policy.allowedMimes,
    };
  }
  return null;
}

/** Lowercase hex sha256 of the file, or null when the runtime has no WebCrypto (a non-secure origin). */
export async function sha256Hex(
  file: UploadFileLike,
  subtle: Pick<SubtleCrypto, "digest"> | null | undefined = globalThis.crypto?.subtle,
): Promise<string | null> {
  if (!subtle) return null;
  const bytes = await file.arrayBuffer();
  const digest = await subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Runs the whole flow for one file. Never throws on a user-caused failure: the caller renders `failure.message`
 * beside the field, because a file field that throws into React's error boundary loses the rest of the form.
 */
export async function uploadFile(
  input: {
    file: UploadFileLike;
    formId: string;
    formVersion: number;
    fieldKey: string;
    policy: UploadPolicy;
    clientKey?: string;
  },
  transport: UploadTransport,
): Promise<UploadOutcome<{ assetKey: string }, FormUploadFailure>> {
  const refused = checkUploadFile(input.file, input.policy);
  if (refused) return { ok: false, failure: refused };

  const sha256 = await sha256Hex(input.file, transport.subtle);
  if (sha256 === null) {
    // The ticket can be minted without a digest, but then the object carries no claim and finalize cannot compare
    // one. Refusing is honest; a silently digest-less upload would look verified and would not be.
    return {
      ok: false,
      failure: { code: "hash_unavailable" },
    };
  }

  let grant: UploadTicketGrantLike;
  try {
    grant = await transport.requestTicket({
      formId: input.formId,
      formVersion: input.formVersion,
      fieldKey: input.fieldKey,
      fileName: input.file.name,
      mimeType: input.file.type.trim().toLowerCase(),
      bytes: input.file.size,
      sha256,
      ...(input.clientKey === undefined ? {} : { clientKey: input.clientKey }),
    });
  } catch (cause) {
    return {
      ok: false,
      failure: { code: "ticket_refused", cause: cause instanceof Error ? cause.message : null },
    };
  }

  const put = await transport.put(
    grant.uploadUrl,
    {
      // Both are signed into the URL: the bucket rejects a different type, and the browser's own Content-Length
      // makes a different body a signature mismatch.
      "Content-Type": input.file.type.trim().toLowerCase(),
      "x-amz-checksum-sha256": checksumBase64(sha256),
      "x-amz-meta-sha256": sha256,
    },
    input.file,
  );
  if (!put.ok) {
    return {
      ok: false,
      failure: { code: "put_failed", ...(put.status ? { status: put.status } : {}) },
    };
  }
  return { ok: true, assetKey: grant.assetKey };
}

export function checksumBase64(hex: string): string {
  // Both forms are byte-identical in node and the browser; no Buffer.
  let binary = "";
  for (let index = 0; index < hex.length; index += 2) {
    binary += String.fromCharCode(Number.parseInt(hex.slice(index, index + 2), 16));
  }
  return btoa(binary);
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${Math.round((bytes / (1024 * 1024)) * 10) / 10} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}
