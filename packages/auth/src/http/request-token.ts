/**
 * Where a caller is willing to read a bearer token from.
 *
 * The extractor accepted `Authorization`, `?access_token=` **and** an `access_token` cookie unconditionally — three
 * transports with no policy, so a surface that should only accept a header also accepted a query parameter (logged by
 * every proxy in the path) and a cookie. The policy is the caller's, and it is required (AUTH-07).
 */
export type TokenSource = "header" | "query" | "cookie";

export type TokenPolicy = {
  /** In precedence order: the first source that yields a token wins. */
  sources: readonly TokenSource[];
};

type TokenReadInput = {
  headers: Headers;
  url?: string;
};

const BEARER = /^Bearer\s+(.+)$/i;

/**
 * Read a bearer token under an explicit policy.
 *
 * A cookie that cannot be percent-decoded is **not** a token: the old code returned the raw value, which meant a
 * malformed header was trusted as a credential.
 */
export function accessTokenFromRequest(
  request: TokenReadInput,
  policy: TokenPolicy,
): string | null {
  for (const source of policy.sources) {
    const token = readSource(request, source);
    if (token) return token;
  }
  return null;
}

function readSource(request: TokenReadInput, source: TokenSource): string | null {
  if (source === "header") {
    const match = BEARER.exec(request.headers.get("Authorization") ?? "");
    return match?.[1]?.trim() || null;
  }

  if (source === "query") {
    if (!request.url) return null;
    return new URL(request.url).searchParams.get("access_token")?.trim() || null;
  }

  const cookie = request.headers.get("Cookie") ?? "";
  const raw = cookie.match(/(?:^|;\s*)access_token=([^;]*)/)?.[1];
  if (!raw) return null;
  try {
    return decodeURIComponent(raw).trim() || null;
  } catch {
    return null;
  }
}
