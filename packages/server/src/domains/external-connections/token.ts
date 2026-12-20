import { createHash, randomBytes } from "node:crypto";

/**
 * The external connection credential (AR-B3).
 *
 * A connection is a distinct external agent identity, so its credential is not the user's session JWT and not an
 * org-wide token. It is an opaque 256-bit random secret with a recognisable prefix; only its SHA-256 hash is stored,
 * and the value is shown once at creation. Precedent: GitHub fine-grained personal access tokens (prefix + random
 * secret + hash-only storage, display once), rather than a signed envelope. A random secret needs no signing key and
 * revocation is the stored row; there is no claim to parse or widen.
 */
export const EXTERNAL_CONNECTION_TOKEN_PREFIX = "nmec_";

/** The value a Bearer header must carry to be treated as a connection credential. */
export function isExternalConnectionCredential(value: string | null | undefined): value is string {
  return (
    typeof value === "string" &&
    value.startsWith(EXTERNAL_CONNECTION_TOKEN_PREFIX) &&
    value.length > EXTERNAL_CONNECTION_TOKEN_PREFIX.length
  );
}

/** SHA-256 hex of the full credential. This is the only form persisted or looked up. */
export function hashExternalConnectionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function generateExternalConnectionToken(): { token: string; tokenHash: string } {
  const token = `${EXTERNAL_CONNECTION_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  return { token, tokenHash: hashExternalConnectionToken(token) };
}
