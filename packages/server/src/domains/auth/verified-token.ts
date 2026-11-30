import { verifyAccessToken } from "@noname/auth";
import { zitadelIssuer } from "../../platform/zitadel-issuer";
import { resolveZitadelJwk } from "./adapters/zitadel/jwks";

/**
 * Origin-side access-token verification (request-independent half).
 *
 * Anywhere the API derives identity, roles, or permissions from a caller-supplied token, it must come
 * from here — never from the unverified `decodeAccessTokenPayload` path. The Context-bound helpers
 * (request caching) live in `http/verified-token.ts`; this module has no Hono dependency, so
 * non-HTTP callers (bootstrap, agent registry) can verify a token without importing the HTTP layer.
 */

/**
 * Audiences this API accepts as its own identity.
 *
 * ZITADEL access tokens carry several audiences — the OIDC client id, the project id, and the
 * resource owner. Accepting both of our identifiers keeps verification correct regardless of which
 * one the deployment happens to put in `aud`, instead of failing closed on a single-value mismatch.
 */
function acceptableAudiences(): string[] | undefined {
  const ids = [
    process.env.ZITADEL_CLIENT_ID,
    process.env.ZITADEL_PROJECT_ID,
    process.env.ZITADEL_PLATFORM_PROJECT_ID,
  ]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));
  return ids.length > 0 ? ids : undefined;
}

/** Verify a token with no request context available (e.g. a callback that only receives a bearer string). */
export async function verifyTokenPayload(token: string): Promise<Record<string, unknown> | null> {
  return verifyAccessToken(token, {
    issuer: zitadelIssuer(),
    audience: acceptableAudiences(),
    resolveKey: resolveZitadelJwk,
  });
}
