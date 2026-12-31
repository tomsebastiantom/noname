/**
 * Read a bearer token from the `Authorization` header only.
 *
 * The extractor used to accept `Authorization`, `?access_token=` and an `access_token` cookie unconditionally, so
 * every surface accepted credentials in query strings (logged by every proxy) and in ambient cookies. The session
 * cookie is now the only browser credential, decrypted and translated to a Bearer header by the edge BFF; no raw
 * access token is accepted from a query parameter or cookie anywhere.
 */
type TokenReadInput = {
  headers: Headers;
};

const BEARER = /^Bearer\s+(.+)$/i;

export function accessTokenFromRequest(request: TokenReadInput): string | null {
  const match = BEARER.exec(request.headers.get("Authorization") ?? "");
  return match?.[1]?.trim() || null;
}
