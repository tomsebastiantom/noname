import { createSign } from "node:crypto";

/**
 * ZITADEL service-account credentials and the RFC 7523 `private_key_jwt` exchange — the one
 * implementation (D6).
 *
 * Node-only (`node:crypto`), so it is a **subpath** (`@noname/auth/service-account`), never part of
 * the browser-safe `@noname/auth` barrel: the client and the edge both import that barrel. The
 * browser tsconfig excludes this module, which keeps it out of the browser *program*; that exclusion
 * does not stop an import. A browser import of this subpath is a build failure (no `node:crypto` in
 * the bundler's target), and `duplicate-seams-guard.test.ts` fails if `packages/client` or
 * `packages/workers` ever names it.
 *
 * The exchange has three callers with three different error contracts (the API's typed
 * `ZitadelTokenError`, the eval worker's plain `Error`, provisioning's `ServiceUnavailableError`).
 * `requestServiceAccountToken` therefore returns a discriminated result instead of throwing, and
 * each caller maps it — one wire implementation, each caller's own failure type. Before D6 the
 * assertion, the POST and the response parse existed three times (eval, kernel auth, management).
 */

export type ServiceAccountKey = {
  type?: string;
  keyId: string;
  userId: string;
  key: string;
};

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** The OAuth token response shape both ZITADEL grants return. */
export type OAuthTokenResponse = {
  accessToken: string;
  expiresIn: number;
  tokenType: string;
  /** Present when the exchange requests `openid`; carries the subject's ID-token claims. */
  idToken?: string;
  /** RFC 8693 response field; validated against the requested token type. */
  issuedTokenType?: string;
};

export type ServiceAccountTokenResult =
  | ({ ok: true } & OAuthTokenResponse)
  | {
      ok: false;
      /** Upstream HTTP status (200 when ZITADEL answered without a token). */
      status: number;
      errorCode: string | null;
      description: string | null;
      /** Whether the body parsed as JSON. `false` is a signal the caller should record, not ignore. */
      bodyDecoded: boolean;
      /** `HTTP 400 invalid_grant: bad assertion` — callers add their own prefix/class. */
      message: string;
    };

function base64url(value: Buffer | string): string {
  return Buffer.from(value).toString("base64url");
}

/**
 * RFC 7523 client assertion: `iss`/`sub` are the service account's user id, `aud` the issuer, and
 * the key id selects the public key ZITADEL holds. The TTL is a parameter because the eval worker's
 * token lives for the whole sweep (600 s by default) while the API's actor token lives 300 s.
 */
export function buildServiceAccountAssertion(
  key: ServiceAccountKey,
  issuer: string,
  nowSeconds = Math.floor(Date.now() / 1000),
  ttlSeconds = 300,
): string {
  const header = { alg: "RS256", typ: "JWT", kid: key.keyId };
  const payload = {
    iss: key.userId,
    sub: key.userId,
    aud: issuer,
    iat: nowSeconds,
    exp: nowSeconds + ttlSeconds,
  };
  const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  return `${signingInput}.${base64url(signer.sign(key.key))}`;
}

export function parseTokenResponse(body: unknown): OAuthTokenResponse | null {
  if (!body || typeof body !== "object") return null;
  const record = body as Record<string, unknown>;
  if (typeof record.access_token !== "string" || record.access_token === "") return null;
  return {
    accessToken: record.access_token,
    expiresIn: typeof record.expires_in === "number" ? record.expires_in : 0,
    tokenType: typeof record.token_type === "string" ? record.token_type : "Bearer",
    idToken: typeof record.id_token === "string" ? record.id_token : undefined,
    issuedTokenType:
      typeof record.issued_token_type === "string" ? record.issued_token_type : undefined,
  };
}

function errorFields(body: unknown): { errorCode: string | null; description: string | null } {
  if (!body || typeof body !== "object") return { errorCode: null, description: null };
  const record = body as Record<string, unknown>;
  return {
    errorCode: typeof record.error === "string" ? record.error : null,
    description: typeof record.error_description === "string" ? record.error_description : null,
  };
}

function httpMessage(status: number, errorCode: string | null, description: string | null): string {
  return `HTTP ${status}${errorCode ? ` ${errorCode}` : ""}${description ? `: ${description}` : ""}`;
}

/**
 * RFC 7523: exchange a signed service-account assertion for an access token.
 *
 * Returns failures instead of throwing so each caller keeps its own error class (see the module
 * doc). `scopes` defaults to `openid`, the narrowest scope that yields an id token.
 */
export async function requestServiceAccountToken(
  input: {
    issuer: string;
    key: ServiceAccountKey;
    scopes?: string;
    assertionTtlSeconds?: number;
  },
  fetchImpl: FetchLike = fetch,
): Promise<ServiceAccountTokenResult> {
  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion: buildServiceAccountAssertion(
      input.key,
      input.issuer,
      Math.floor(Date.now() / 1000),
      input.assertionTtlSeconds ?? 300,
    ),
    scope: input.scopes ?? "openid",
  });

  const response = await fetchImpl(`${input.issuer.replace(/\/$/, "")}/oauth/v2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });

  const text = await response.text();
  let parsedBody: unknown = null;
  let bodyDecoded = false;
  try {
    parsedBody = JSON.parse(text) as unknown;
    bodyDecoded = true;
  } catch {
    // A non-JSON body is a valid failure answer (a proxy or gateway page). The caller gets
    // `bodyDecoded: false` so it can record the swallowed decode failure instead of losing it.
  }

  if (!response.ok) {
    const { errorCode, description } = errorFields(parsedBody);
    return {
      ok: false,
      status: response.status,
      errorCode,
      description,
      bodyDecoded,
      message: httpMessage(response.status, errorCode, description),
    };
  }

  const parsed = parseTokenResponse(parsedBody);
  if (!parsed) {
    return {
      ok: false,
      status: response.status,
      errorCode: null,
      description: "no access_token",
      bodyDecoded,
      message: httpMessage(response.status, null, "no access_token"),
    };
  }
  return { ok: true, ...parsed };
}

const cache = new Map<string, { accessToken: string; userId: string; expiresAt: number }>();

/** Test hook — the cache is process-wide by design (one token per key+project per process). */
export function resetServiceAccountTokenCacheForTests(): void {
  cache.clear();
}

/**
 * The eval worker's and CLI's contract, preserved from `@noname/eval` (D6 moved the home, not the
 * shape): a project-scoped short-lived token, cached per `keyId:projectId` until 30 s before the
 * **token's own** expiry (`expires_in`), falling back to the requested TTL when the IdP omits it,
 * throwing a plain `Error` on failure. Both callers turn the message into their own exit path.
 */
export async function createServiceAccountToken(options: {
  key: ServiceAccountKey;
  issuer: string;
  projectId: string;
  ttlSeconds?: number;
}): Promise<{ accessToken: string; userId: string }> {
  const ttl = options.ttlSeconds ?? 600;
  const cacheKey = `${options.key.keyId}:${options.projectId}`;
  const cached = cache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now() + 30_000) {
    return { accessToken: cached.accessToken, userId: cached.userId };
  }

  const now = Math.floor(Date.now() / 1000);
  const result = await requestServiceAccountToken({
    issuer: options.issuer,
    key: options.key,
    assertionTtlSeconds: ttl,
    scopes: `openid profile urn:zitadel:iam:org:project:id:${options.projectId}:aud`,
  });
  if (!result.ok) {
    throw new Error(
      `service-account token exchange failed: ${result.status} ${result.description ?? "no access_token"}`,
    );
  }

  // Cache by the IdP's lifetime, not the requested one: a token that expires earlier than the
  // assertion TTL must not be reused until the requested TTL passes.
  const lifetimeSeconds = result.expiresIn > 0 ? result.expiresIn : ttl;
  cache.set(cacheKey, {
    accessToken: result.accessToken,
    userId: options.key.userId,
    expiresAt: (now + lifetimeSeconds) * 1000,
  });
  return { accessToken: result.accessToken, userId: options.key.userId };
}
