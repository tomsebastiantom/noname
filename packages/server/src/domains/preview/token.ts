import { createHmac, timingSafeEqual } from "node:crypto";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";

/**
 * Preview session token (RFC-REVIEW-LINK-OPTIONS / PREVIEW-IMPLEMENTATION-PLAN P1–P2).
 *
 * A signed, short-lived credential that switches one browser into the `preview` environment: it names
 * the org (and optionally the snapshot) but grants nothing on its own — the route that mints it already
 * required an editor permission, and every read still goes through the tenant boundary.
 */

export interface PreviewSessionPayload {
  orgId: string;
  snapshotId: string | null;
  exp: number;
}

export const PREVIEW_SESSION_TTL_MS = 60 * 60 * 1000;
/** Dev/default name. Production uses the `__Host-` form (see `previewCookieName`). */
export const PREVIEW_COOKIE = "nn_preview";
export const PREVIEW_COOKIE_HOST_PREFIXED = "__Host-nn_preview";

/**
 * Which cookie name to use.
 *
 * `__Host-` is not cosmetic: the browser **rejects** such a cookie unless it is `Secure`, has `Path=/`
 * and **no `Domain`**. That converts "we remembered to omit Domain" into something the browser enforces,
 * which is the isolation the preview design relies on. It cannot be used on plain HTTP, so production
 * gets it by default and development keeps the plain name.
 */
export function previewCookieName(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = env.PREVIEW_COOKIE_NAME?.trim();
  if (explicit) return explicit;
  return env.NODE_ENV === "production" ? PREVIEW_COOKIE_HOST_PREFIXED : PREVIEW_COOKIE;
}

/**
 * Whether the cookie must carry `Secure`. Derived from the name (a `__Host-` cookie without `Secure` is
 * rejected by the browser, so it is never optional there), overridable for deployments that terminate
 * TLS elsewhere and still want `Secure` on a plain name.
 */
export function previewCookieSecure(
  env: NodeJS.ProcessEnv = process.env,
  name = previewCookieName(env),
): boolean {
  if (name.startsWith("__Host-")) return true;
  const explicit = env.PREVIEW_COOKIE_SECURE?.trim();
  if (explicit) return explicit === "true";
  return env.NODE_ENV === "production";
}

/**
 * The HMAC key for preview sessions.
 *
 * `PREVIEW_SESSION_SECRET` wins, `AUTH_SECRET` is the existing fallback. In production neither may be
 * absent: the literal below is committed to this repository, so using it there would mean anyone who can
 * read the source can mint a preview session for any org. Boot refuses that configuration too (see
 * `shared/production-secrets.ts`); this throw covers any path that reaches signing without boot.
 */
function secret(): string {
  const configured = process.env.PREVIEW_SESSION_SECRET?.trim() || process.env.AUTH_SECRET?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") {
    throw new ServiceUnavailableError(
      "PREVIEW_SESSION_SECRET (or AUTH_SECRET) is required in production: refusing to sign preview " +
        "sessions with the built-in development secret.",
    );
  }
  // Local development only: a stable value so preview links survive a restart.
  return "dev-preview-session-secret-do-not-use-in-production";
}

function sign(encoded: string): string {
  return createHmac("sha256", secret()).update(encoded).digest("base64url");
}

export function signPreviewSession(
  payload: { orgId: string; snapshotId?: string | null },
  now = Date.now(),
  ttlMs = PREVIEW_SESSION_TTL_MS,
): { token: string; expiresAt: Date } {
  const body = Buffer.from(
    JSON.stringify({
      orgId: payload.orgId,
      snapshotId: payload.snapshotId ?? null,
      exp: now + ttlMs,
    }),
  ).toString("base64url");
  return { token: `${body}.${sign(body)}`, expiresAt: new Date(now + ttlMs) };
}

export function verifyPreviewSession(
  token: string,
  now = Date.now(),
): PreviewSessionPayload | null {
  const [encoded, signature] = token.split(".");
  if (!encoded || !signature) return null;
  const expected = Buffer.from(sign(encoded));
  const provided = Buffer.from(signature);
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) return null;
  let payload: PreviewSessionPayload;
  try {
    payload = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as PreviewSessionPayload;
  } catch (cause) {
    noteSwallowed("preview.token", cause);
    return null;
  }
  if (typeof payload.orgId !== "string") return null;
  if (payload.snapshotId !== null && typeof payload.snapshotId !== "string") return null;
  if (typeof payload.exp !== "number" || payload.exp < now) return null;
  return payload;
}
