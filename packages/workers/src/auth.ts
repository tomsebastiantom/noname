import { parseJwt } from "@cfworker/jwt";
import { accessTokenFromRequest, resolveIdentityFromTokenPayload } from "@noname/auth";
import { createCachedGetKey } from "./jwks-cache";
import { createRequestContext, logLine } from "./request-context";
import type { EdgeContext, Env } from "./types";

/**
 * The `aud` claim, or an empty list when it cannot be read.
 */
function audiencesOf(token: string): string[] {
  try {
    const segment = token.split(".")[1] ?? "";
    const padded = segment.replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(atob(padded + "=".repeat((4 - (padded.length % 4)) % 4))) as {
      aud?: unknown;
    };
    if (Array.isArray(json.aud))
      return json.aud.filter((value): value is string => typeof value === "string");
    return typeof json.aud === "string" ? [json.aud] : [];
  } catch {
    return [];
  }
}

/**
 * `@cfworker/jwt` validates against a single audience, so pick the one this token actually carries.
 *
 * Verification still fails closed when nothing matches: we fall back to the tenant client, which the token does not
 * carry, and the parse result is invalid.
 */
function matchedAudience(token: string, env: Env): string {
  const present = audiencesOf(token);
  const ours = acceptableAudiences(env);
  return ours.find((id) => present.includes(id)) ?? env.ZITADEL_CLIENT_ID;
}

function acceptableAudiences(env: Env): string[] {
  return [env.ZITADEL_CLIENT_ID, env.ZITADEL_PROJECT_ID, env.ZITADEL_PLATFORM_PROJECT_ID]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));
}

/**
 * What happened to the token on this request.
 *
 * The old `tryParseJwt` returned `EdgeContext | null`, so "the caller is anonymous" and "we could not verify the
 * token because the JWKS fetch failed" were the same value (AUTH-03). An operator could not see a verification
 * outage, and the two cases could not be answered differently.
 */
export type TokenOutcome =
  | { kind: "none" }
  | {
      kind: "invalid";
      reason: "invalid_token" | "verification_error" | "identity_error";
      detail: string;
    }
  | { kind: "ok"; context: EdgeContext };

type VerifyJwt = (input: {
  jwt: string;
  issuer: string;
  audience: string;
  resolveKey: ReturnType<typeof createCachedGetKey>;
}) => Promise<{ valid: boolean; payload?: unknown; reason?: string }>;

/** Injectable so the outcome mapping is testable without minting real tokens. */
/** Verify an explicitly extracted access token (Bearer header or decrypted session cookie). */
export async function parseAccessToken(
  token: string,
  env: Env,
  deps: { verify?: VerifyJwt } = {},
): Promise<TokenOutcome> {
  let result: Awaited<ReturnType<VerifyJwt>>;
  try {
    const verify = deps.verify ?? (parseJwt as unknown as VerifyJwt);
    result = await verify({
      jwt: token,
      issuer: env.ZITADEL_ISSUER,
      audience: matchedAudience(token, env),
      resolveKey: createCachedGetKey(env),
    });
  } catch (cause) {
    // A thrown verification is infrastructure (JWKS fetch, clock, malformed key), not an anonymous caller.
    return {
      kind: "invalid",
      reason: "verification_error",
      detail: cause instanceof Error ? cause.message : String(cause),
    };
  }

  if (!result.valid) {
    return {
      kind: "invalid",
      reason: "invalid_token",
      detail: result.reason ?? "token did not validate",
    };
  }

  const payload = result.payload as unknown as Record<string, unknown>;
  const projectId = env.ZITADEL_PROJECT_ID?.trim() || undefined;
  try {
    return {
      kind: "ok",
      context: await resolveIdentityFromTokenPayload(token, payload, {
        projectId,
        issuer: env.ZITADEL_ISSUER,
        /**
         * No `allowProjectIdFallback` here, deliberately (D-001c review).
         *
         * That flag scans EVERY `urn:zitadel:iam:org:project:*:roles` claim in the token when the
         * configured project yields no roles. Role names are not project-scoped, so a role granted in an
         * unrelated project would read as this project's role — and with the vertical keys now crossing
         * the boundary, that would make a foreign grant assertable to the origin. The server keeps the
         * flag behind `allowProjectIdFallbackFromEnv`, which forces it off when `NODE_ENV=production`;
         * a Worker has no such fence to trust, so it is dropped rather than gated on another variable.
         * A stale local `ZITADEL_PROJECT_ID` now fails closed (roles dropped, panels projected away) and
         * the fix is the project id, which `wrangler.toml` / `pnpm init:zitadel` own.
         */
      }),
    };
  } catch (cause) {
    return {
      kind: "invalid",
      reason: "identity_error",
      detail: cause instanceof Error ? cause.message : String(cause),
    };
  }
}

/**
 * Verify the request's Bearer header, if any. Session-cookie authentication is resolved separately by the edge
 * BFF (`session.ts`): the raw browser cookie is never forwarded to the origin and no `?access_token=` or
 * `access_token` cookie is accepted here.
 */
export async function parseToken(
  request: Request,
  env: Env,
  deps: { verify?: VerifyJwt } = {},
): Promise<TokenOutcome> {
  const token = accessTokenFromRequest(request);
  if (!token) return { kind: "none" };
  return parseAccessToken(token, env, deps);
}

/** The response for a caller the edge could not authenticate. */
export function unauthenticatedResponse(
  request: Request,
  env: Env,
  outcome: Exclude<TokenOutcome, { kind: "ok" }> = { kind: "none" },
): Response {
  if (outcome.kind === "invalid") {
    // Visible on purpose: a verification failure is an incident, an anonymous request is not.
    logLine(createRequestContext("UNKNOWN", new URL(request.url).pathname), {
      level: "warn",
      message: `token rejected (${outcome.reason}): ${outcome.detail}`,
    });
  }

  const url = new URL(request.url);
  // fetch() cannot follow cross-origin login redirects — API clients need 401 JSON.
  if (url.pathname.startsWith("/api/")) {
    return Response.json(
      outcome.kind === "invalid"
        ? { error: "Unauthorized — token rejected", code: outcome.reason }
        : { error: "Unauthorized — sign in required", code: "unauthenticated" },
      { status: 401 },
    );
  }
  const authRequestId = encodeURIComponent(url.pathname + url.search);
  return Response.redirect(
    `${env.ZITADEL_ISSUER}/ui/v2/login/login?authRequest=${authRequestId}`,
    302,
  );
}

/** Identity for a request, or the response to send instead. */
export async function validateJwt(request: Request, env: Env): Promise<EdgeContext | Response> {
  const outcome = await parseToken(request, env);
  return outcome.kind === "ok" ? outcome.context : unauthenticatedResponse(request, env, outcome);
}
