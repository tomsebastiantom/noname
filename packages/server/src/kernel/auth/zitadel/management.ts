import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { requestServiceAccountToken, type ServiceAccountKey } from "@noname/auth/service-account";
import { ConflictError, ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import { noteSwallowed } from "../../../platform/swallowed";
import { recordManagementTokenWarm } from "../../runtime/metrics";
import { zitadelIssuer } from "../../runtime/zitadel-issuer";
import { jsonRequestBody } from "./json-body";

const issuer = zitadelIssuer();
const MANAGEMENT_BASE = `${issuer}/management/v1`;
export const ZITADEL_V2_BASE = `${issuer}/v2`;

function loadServiceAccountKey(): ServiceAccountKey {
  if (process.env.ZITADEL_MACHINE_KEY_JSON) {
    return JSON.parse(process.env.ZITADEL_MACHINE_KEY_JSON) as ServiceAccountKey;
  }

  const paths = [
    process.env.ZITADEL_MACHINE_KEY_PATH,
    join(process.cwd(), "zitadel_keys/noname-backend-sa.json"),
    join(process.cwd(), "../../zitadel_keys/noname-backend-sa.json"),
  ].filter((p): p is string => Boolean(p));

  for (const path of paths) {
    if (existsSync(path)) {
      return JSON.parse(readFileSync(path, "utf8")) as ServiceAccountKey;
    }
  }

  throw new ServiceUnavailableError(
    "ZITADEL machine key not found — run pnpm init:zitadel or set ZITADEL_MACHINE_KEY_PATH",
  );
}

/** The module's process-wide mutable state, in one named object rather than a loose binding. */
const moduleState: { cachedToken: { value: string; expiresAt: number } | null } = {
  cachedToken: null,
};

async function getManagementToken(): Promise<string> {
  const token = moduleState.cachedToken;
  if (token != null && token.expiresAt > Date.now() + 30_000) {
    return token.value;
  }

  const sa = loadServiceAccountKey();
  // Same RFC 7523 exchange as the API's actor token and the eval worker (one implementation, D6);
  // management only differs in scope and in caching by the IdP's `expires_in`.
  const result = await requestServiceAccountToken({
    issuer,
    key: sa,
    scopes: "openid urn:zitadel:iam:org:project:id:zitadel:aud",
  });
  if (!result.ok) {
    throw new ServiceUnavailableError(
      `ZITADEL management token failed: ${result.description ?? result.status}`,
    );
  }

  moduleState.cachedToken = {
    value: result.accessToken,
    expiresAt: Date.now() + (result.expiresIn || 3600) * 1000,
  };
  return result.accessToken;
}

function orgHeaders(orgId: string, token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "x-zitadel-orgid": orgId,
  };
}

async function managementRequest<T>(
  orgId: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const token = await getManagementToken();
  const res = await fetch(`${MANAGEMENT_BASE}${path}`, {
    method,
    headers: orgHeaders(orgId, token),
    body: jsonRequestBody(body),
  });

  const text = await res.text();
  let parsed: unknown = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch (cause) {
      noteSwallowed("auth.management-error-parse", cause);
      parsed = { message: text };
    }
  }

  const err = parsed as { code?: number | string; message?: string };
  const alreadyExists =
    err.code === 6 ||
    err.code === "already_exists" ||
    err.message?.toLowerCase().includes("already");

  if (!res.ok && !alreadyExists) {
    throw new ServiceUnavailableError(`ZITADEL ${path} → ${res.status}: ${err.message ?? text}`, {
      status: res.status,
      ...(typeof err.code === "number" ? { code: err.code } : {}),
    });
  }

  return parsed as T;
}

async function ensureOrgLoginPolicy(orgId: string): Promise<void> {
  let policy: { allowExternalIdp?: boolean; allowUsernamePassword?: boolean } | undefined;

  try {
    const current = await managementRequest<{
      policy?: { allowExternalIdp?: boolean; allowUsernamePassword?: boolean };
    }>(orgId, "GET", "/policies/login");
    policy = current.policy;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!message.includes("Login Policy not found")) {
      throw err;
    }
    await managementRequest(orgId, "POST", "/policies/login", {
      allowExternalIdp: true,
      allowUsernamePassword: true,
    });
    return;
  }

  if (policy?.allowExternalIdp === true) {
    return;
  }

  try {
    await managementRequest(orgId, "PUT", "/policies/login", {
      ...policy,
      allowExternalIdp: true,
      allowUsernamePassword: policy?.allowUsernamePassword ?? true,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (!message.includes("NotChanged")) {
      throw err;
    }
  }
}

async function ensureIdpOnLoginPolicy(orgId: string, idpId: string): Promise<void> {
  await ensureOrgLoginPolicy(orgId);
  await managementRequest(orgId, "POST", "/policies/login/idps", {
    idpId,
    ownerType: "IDP_OWNER_TYPE_ORG",
  });
}

export async function upsertZitadelIdp(
  orgId: string,
  zitadelPath: string,
  displayName: string,
  payload: Record<string, unknown>,
  existingIdpId?: string,
): Promise<string> {
  if (existingIdpId) {
    try {
      await managementRequest(orgId, "PUT", `/idps/${zitadelPath}/${existingIdpId}`, payload);
      await ensureIdpOnLoginPolicy(orgId, existingIdpId);
      return existingIdpId;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!message.includes("NotExisting") && !message.includes("404")) {
        throw err;
      }
    }
  }

  const created = await managementRequest<{ id?: string }>(
    orgId,
    "POST",
    `/idps/${zitadelPath}`,
    payload,
  );
  if (!created.id) {
    throw new ServiceUnavailableError(`ZITADEL did not return a ${displayName} IdP id`);
  }

  await ensureIdpOnLoginPolicy(orgId, created.id);
  return created.id;
}

/**
 * A management-v1 user search row. v1 names the id `id`; the v2 user service names it `userId`. Both spellings
 * are read so a build difference cannot turn "this org has the user" into "no user here".
 */
export interface ManagementUserRow {
  id?: string;
  userId?: string;
  state?: string;
  human?: {
    profile?: { givenName?: string; familyName?: string; displayName?: string };
    email?: { email?: string };
  };
}

/**
 * Search users **scoped to one organization** through management v1 (`POST /management/v1/users/_search`).
 *
 * Why not the v2 `POST /users` search: in this ZITADEL build v2 is **not org-scoped**. A live probe on 2026-12-24
 * (`x-zitadel-orgid: walk-fr`, email owned by `walk-fr3`) returned the `walk-fr3` user id, while the same query on
 * management v1 with the org header returned exactly `walk-fr3`'s two users. Identity lookups therefore use this
 * scoped endpoint: an email owned by another tenant must read as "absent here", not as a user in the wrong org.
 */
export async function searchManagementUsers(
  orgId: string,
  input: { email: string; limit?: number },
): Promise<ManagementUserRow[]> {
  const body = await managementRequest<{ result?: ManagementUserRow[] }>(
    orgId,
    "POST",
    "/users/_search",
    {
      queries: [
        {
          emailQuery: {
            emailAddress: input.email,
            method: "TEXT_QUERY_METHOD_EQUALS",
          },
        },
      ],
      limit: input.limit ?? 1,
    },
  );
  return body.result ?? [];
}

/**
 * Warm the management token at boot so the first admin mutation does not pay the RFC 7523 exchange.
 *
 * `getManagementToken` caches per process, which made the *first* call of a process the expensive one — and
 * that call is usually a mutation (`POST /api/auth/:org/users/:id/deactivate`), not a read. The exchange plus
 * the ZITADEL v2 call then has to fit the edge's 10 s origin budget (`DEFAULT_FETCH_TIMEOUT_MS`); when it did
 * not, the edge answered 503 `origin_timeout` and the origin committed the write anyway, so the operator saw a
 * failure for a change that happened. Warming moves the exchange to boot, off the request path.
 *
 * **Never throws, never blocks boot.** A ZITADEL outage must not turn into an API that does not start: the
 * return value is the outcome, the caller decides what to report, and the lazy path in `getManagementToken`
 * still serves the first request (it simply pays what it always paid). The latency is recorded either way, so
 * "the budget is too tight for a cold boot" is a metric question rather than a guess.
 *
 * No refresh timer: the cache already refreshes lazily with a 30 s margin, and a timer would add a second
 * source of truth for expiry plus a shutdown registration. Boot is the only cold point worth removing.
 */
export async function warmManagementToken(
  now: () => number = Date.now,
): Promise<ManagementTokenWarmResult> {
  const startedAt = now();
  try {
    await getManagementToken();
    const latencyMs = now() - startedAt;
    recordManagementTokenWarm("ok", latencyMs / 1000);
    return { ok: true, latencyMs };
  } catch (error) {
    const latencyMs = now() - startedAt;
    recordManagementTokenWarm("error", latencyMs / 1000);
    return { ok: false, latencyMs, error };
  }
}

/** What warming the token cost and whether it worked — an outcome, not an exception. */
export type ManagementTokenWarmResult =
  | { ok: true; latencyMs: number }
  | { ok: false; latencyMs: number; error: unknown };

/** Test hook — reset cached management token between tests. */
export function resetManagementTokenCache(): void {
  moduleState.cachedToken = null;
}

export { getManagementToken };

/** Connect/gRPC-style ZITADEL APIs (project roles, authorizations, etc.). */
export async function connectRequest<T>(
  orgId: string,
  path: string,
  body?: unknown,
  method = "POST",
): Promise<T> {
  const token = await getManagementToken();
  const res = await fetch(`${issuer}${path}`, {
    method,
    headers: {
      ...orgHeaders(orgId, token),
      "Connect-Protocol-Version": "1",
    },
    body: jsonRequestBody(body),
  });

  const text = await res.text();
  let parsed: unknown = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch (cause) {
      noteSwallowed("auth.management-error-parse", cause);
      parsed = { message: text };
    }
  }

  const err = parsed as { code?: number | string; message?: string };
  const alreadyExists =
    err.code === 6 ||
    err.code === "already_exists" ||
    err.message?.toLowerCase().includes("already");

  if (!res.ok && !alreadyExists) {
    const numericCode =
      typeof err.code === "number"
        ? err.code
        : typeof err.code === "string" && /^\d+$/.test(err.code)
          ? Number(err.code)
          : undefined;
    throw new ServiceUnavailableError(
      `ZITADEL connect ${path} → ${res.status}: ${err.message ?? text}`,
      {
        status: res.status,
        ...(numericCode === undefined ? {} : { code: numericCode }),
      },
    );
  }

  return parsed as T;
}

/**
 * Options for `v2Request`.
 *
 * `redactResponseBody` is for requests that carry a one-time secret (the generated human-create bootstrap
 * password): an echoing upstream/proxy response must never place that secret in a thrown error message or its
 * details, because the route serialises the error and callers may log or persist it (RFC §9.1). Status and
 * ZITADEL's numeric gRPC code remain as data so already-exists classification is unaffected.
 */
export type V2RequestOptions = {
  redactResponseBody?: boolean;
};

export async function v2Request<T>(
  orgId: string,
  method: string,
  path: string,
  body?: unknown,
  options?: V2RequestOptions,
): Promise<T> {
  const token = await getManagementToken();
  const res = await fetch(`${ZITADEL_V2_BASE}${path}`, {
    method,
    headers: orgHeaders(orgId, token),
    body: jsonRequestBody(body),
  });

  const text = await res.text();
  let parsed: unknown = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as unknown;
    } catch (cause) {
      noteSwallowed("auth.management-error-parse", cause);
      parsed = { message: text };
    }
  }

  const err = parsed as { code?: number | string; message?: string };
  const alreadyExists =
    err.code === 6 ||
    err.code === "already_exists" ||
    err.message?.toLowerCase().includes("already");

  if (!res.ok) {
    const numericCode =
      typeof err.code === "number"
        ? err.code
        : typeof err.code === "string" && /^\d+$/.test(err.code)
          ? Number(err.code)
          : undefined;
    const details = {
      status: res.status,
      ...(numericCode === undefined ? {} : { code: numericCode }),
    };
    if (options?.redactResponseBody) {
      // Keep only non-body facts: HTTP status + ZITADEL's numeric code (if present). Never err.message/text.
      if (alreadyExists) {
        throw new ConflictError("Resource already exists", details);
      }
      throw new ServiceUnavailableError(
        `ZITADEL v2 ${path} → ${res.status}: response body redacted (request carried a one-time secret)`,
        details,
      );
    }
    if (alreadyExists) {
      throw new ConflictError(err.message ?? "Resource already exists", details);
    }
    throw new ServiceUnavailableError(
      `ZITADEL v2 ${path} → ${res.status}: ${err.message ?? text}`,
      details,
    );
  }

  return parsed as T;
}

/**
 * `v2Request` where a 404 is an answer, not a failure.
 *
 * Reads that describe an optional entity (a user id recorded in an analytics event) must distinguish "this ZITADEL user no
 * longer exists" — `null` — from "ZITADEL is having a bad time" — a throw. Flattening both into `null` turned an outage into a
 * cached "no such user", which is exactly the wrong long-lived answer.
 */
export async function v2RequestAllowingNotFound<T>(
  orgId: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<T | null> {
  try {
    return await v2Request<T>(orgId, method, path, body);
  } catch (cause) {
    if (cause instanceof ServiceUnavailableError && /→ 404\b/.test(cause.message)) return null;
    throw cause;
  }
}
