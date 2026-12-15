/**
 * Shared upload contract for the browser's two asset paths.
 *
 * DOM-free on purpose so both paths can reuse the same types and outcome model in node tests:
 *
 * - **Form file fields** use the signed-ticket flow (RFC-FORM-003 §3.2 / D1): the browser asks for a ticket, PUTs
 *   the bytes straight to object storage with the ticket's signed URL and headers, and submits the key.
 * - **Content/media assets** use the multipart `uploadContentAsset` catalog action, because media is not tied to a
 *   form ticket and goes through the asset endpoint.
 *
 * A client-side size/type check is a courtesy, never the authority: the server re-checks and finalize re-reads the
 * stored object. Both paths report failures as data (`UploadOutcome`) instead of throwing into React's tree.
 */

export interface UploadFileLike {
  name: string;
  size: number;
  type: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface UploadPolicy {
  maxBytes: number;
  allowedMimes: readonly string[];
}

export type UploadFailureCode =
  | "too_large"
  | "type_not_allowed"
  | "hash_unavailable"
  | "ticket_refused"
  | "put_failed"
  | "upload_refused"
  | "upload_failed";

/** Failures the form field renders labels for. Keep these codes stable: field-file labels depend on them. */
export type FormUploadFailure =
  | { code: "too_large"; reason: "empty" }
  | { code: "too_large"; reason: "limit"; maxBytes: number }
  | {
      code: "type_not_allowed";
      type: string;
      allowedMimes: readonly string[];
    }
  | { code: "hash_unavailable" }
  | { code: "ticket_refused"; cause: string | null }
  | { code: "put_failed"; status?: number };

/** Failures the content/media adapter reports (the action refused, or it completed without writing an asset). */
export type ContentUploadFailure =
  | { code: "upload_refused"; cause: string | null }
  | { code: "upload_failed" };

export type UploadFailure = FormUploadFailure | ContentUploadFailure;

/**
 * Nested success payload keeps each path's result explicit while sharing the failure arm.
 * The default payload is the form upload's `{ assetKey }`, preserving the original public shape.
 */
export type UploadOutcome<
  T extends object = { assetKey: string },
  F extends UploadFailure = UploadFailure,
> = ({ ok: true } & T) | { ok: false; failure: F };

export interface UploadTicketAsk {
  formId: string;
  formVersion: number;
  fieldKey: string;
  fileName: string;
  mimeType: string;
  bytes: number;
  /** Required: the PUT signs it and the bucket verifies the body against it. */
  sha256: string;
  clientKey?: string;
}

export interface UploadTicketGrantLike {
  uploadUrl: string;
  assetKey: string;
  expiresAt: string;
  maxBytes: number;
  allowedMimes: readonly string[];
}

export interface UploadTransport {
  requestTicket(input: UploadTicketAsk): Promise<UploadTicketGrantLike>;
  put(
    url: string,
    headers: Record<string, string>,
    body: UploadFileLike,
  ): Promise<{ ok: boolean; status?: number }>;
  /** Injectable for tests; defaults to `globalThis.crypto.subtle`. */
  subtle?: Pick<SubtleCrypto, "digest"> | null;
}
