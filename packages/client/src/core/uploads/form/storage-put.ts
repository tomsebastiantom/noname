import type { UploadFileLike } from "../upload-contract";

/**
 * The storage half of the signed-upload flow — the **only** client module allowed to raw-fetch the signed storage
 * PUT.
 *
 * Why a module of its own: the signed PUT is a browser-to-storage transport step, not a catalog action or persisted
 * state. (A runtime `File` can be passed to an action — the media path does — but that is a different, API-proxied
 * upload.) The ticket that authorises this PUT is requested through the `requestFormUploadTicket` action; this
 * module consumes only that grant's presigned URL and the headers the shared flow signed into it. It never accepts a
 * URL from component props, never builds request headers from app state, and attaches no application credentials
 * (cookies/auth are omitted explicitly) — the signature in the URL is the authorization.
 */

export interface StoragePutTarget {
  /** The presigned URL from the server-minted grant (`grant.uploadUrl`); never a prop or arbitrary caller URL. */
  uploadUrl: string;
  /** The signed headers built by the shared upload flow: Content-Type, x-amz-checksum-sha256, x-amz-meta-sha256. */
  headers: Record<string, string>;
}

export interface StoragePutResult {
  ok: boolean;
  status?: number;
}

export async function putToSignedStorage(
  target: StoragePutTarget,
  body: UploadFileLike,
): Promise<StoragePutResult> {
  const response = await fetch(target.uploadUrl, {
    method: "PUT",
    headers: target.headers,
    body: new Blob([await body.arrayBuffer()], { type: body.type }),
    // The presigned URL is the whole authorization: do not forward the app's cookies to the storage origin.
    credentials: "omit",
  });
  return { ok: response.ok, status: response.status };
}
