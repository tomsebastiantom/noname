import { createHmac, timingSafeEqual } from "node:crypto";
import {
  type PreviewEnvironment,
  type PreviewPageDraft,
  previewPageDraftSchema,
} from "@noname/contracts/edge";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";

/**
 * Preview credentials (RFC-REVIEW-LINK-OPTIONS / PREVIEW-IMPLEMENTATION-PLAN P1–P3).
 *
 * Two signed envelopes share one key and one format:
 *
 * - **the view context** (cookie): `{org, environment, snapshotId, audienceKey, locale, exp}` — what a page
 *   request in this browser resolves *as*. It names the org and the axes, and grants nothing on its own:
 *   every read still goes through the tenant boundary and the permission projection.
 * - **the review share** (URL): `{org, s, e}` — an opaque share id and its expiry. The row it names is the
 *   source of truth (revocation, approval, last view); the signature only makes the id unforgeable and the
 *   lookup cheap.
 */

export interface PreviewSessionClaims {
  orgId: string;
  /**
   * `live` or `preview`. Legacy tokens (minted before the view context existed) carry no field and mean
   * `preview`: that is what every preview cookie in the wild was minted to do.
   */
  environment: PreviewEnvironment;
  snapshotId: string | null;
  /** The audience/segment the page resolves as (`?previewAudience=` moved into the session). */
  audienceKey: string | null;
  /** The locale the page resolves in (`?locale=` moved into the session). */
  locale: string | null;
  /**
   * The review share this session was derived from, when it came from a reviewer's link.
   *
   * It is signed into the cookie so the tooling can tell "this browser is reviewing share X" from "this
   * browser is an editor previewing", and so a future re-validation of the row has something to look up.
   * It is **not** an authorization: the cookie is already only issued by the share route, and revocation
   * is bounded by the cookie's own short TTL (see `REVIEW_SHARE_SESSION_TTL_MS`).
   */
  shareId: string | null;
  /** The unpublished page draft this session previews (creator-only), or null for an ordinary preview. */
  pageDraft: PreviewPageDraft | null;
  exp: number;
}

/** The share envelope: an opaque id plus the expiry the row also holds. */
export type ReviewShareToken = {
  orgId: string;
  shareId: string;
  expiresAt: number;
};

export const PREVIEW_SESSION_TTL_MS = 60 * 60 * 1000;
/** Review links are for a human to read and answer; a day would expire mid-review. */
export const REVIEW_SHARE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
/**
 * How long the session a reviewer's link hands out may live.
 *
 * The reviewer's browser holds a cookie, and a cookie cannot be re-checked against the share row without a
 * store lookup per request. Ten minutes is therefore the revocation window for the *derived session*: a
 * link revoked mid-review stops working within it, while the link itself (the URL) 404s immediately. This
 * is the deliberate trade — stated here and in the ledger, not discovered later.
 */
export const REVIEW_SHARE_SESSION_TTL_MS = 10 * 60 * 1000;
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

function seal(payload: Record<string, unknown>): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body)}`;
}

/** Verifies the signature and returns the decoded body, or null. Never throws on malformed input. */
function open(token: string): Record<string, unknown> | null {
  const [encoded, signature] = token.split(".");
  if (!encoded || !signature) return null;
  const expected = Buffer.from(sign(encoded));
  const provided = Buffer.from(signature);
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch (cause) {
    noteSwallowed("preview.token", cause);
    return null;
  }
  return typeof payload === "object" && payload !== null
    ? (payload as Record<string, unknown>)
    : null;
}

function environmentOf(value: unknown): PreviewEnvironment | null {
  if (value === undefined) return "preview"; // legacy session: a preview cookie is what it was
  if (value === "live" || value === "preview") return value;
  return null;
}

function nullableString(value: unknown): { ok: true; value: string | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value === "string") return { ok: true, value };
  return { ok: false };
}

export function signPreviewSession(
  payload: {
    orgId: string;
    environment?: PreviewEnvironment;
    snapshotId?: string | null;
    audienceKey?: string | null;
    locale?: string | null;
    shareId?: string | null;
    pageDraft?: PreviewPageDraft | null;
  },
  now = Date.now(),
  ttlMs = PREVIEW_SESSION_TTL_MS,
): { token: string; expiresAt: Date } {
  const exp = now + ttlMs;
  const token = seal({
    orgId: payload.orgId,
    environment: payload.environment ?? "preview",
    snapshotId: payload.snapshotId ?? null,
    audienceKey: payload.audienceKey ?? null,
    locale: payload.locale ?? null,
    shareId: payload.shareId ?? null,
    pageDraft: payload.pageDraft ?? null,
    exp,
  });
  return { token, expiresAt: new Date(exp) };
}

export function verifyPreviewSession(token: string, now = Date.now()): PreviewSessionClaims | null {
  const payload = open(token);
  if (!payload) return null;
  if (typeof payload.orgId !== "string") return null;
  const environment = environmentOf(payload.environment);
  if (!environment) return null;
  const snapshotId = nullableString(payload.snapshotId);
  const audienceKey = nullableString(payload.audienceKey);
  const locale = nullableString(payload.locale);
  const shareId = nullableString(payload.shareId);
  const pageDraft =
    payload.pageDraft === undefined || payload.pageDraft === null
      ? { ok: true as const, value: null }
      : (() => {
          const parsed = previewPageDraftSchema.safeParse(payload.pageDraft);
          return parsed.success
            ? { ok: true as const, value: parsed.data }
            : { ok: false as const };
        })();
  if (!snapshotId.ok || !audienceKey.ok || !locale.ok || !shareId.ok) return null;
  if (!pageDraft.ok) return null;
  if (typeof payload.exp !== "number" || payload.exp < now) return null;
  return {
    orgId: payload.orgId,
    environment,
    snapshotId: snapshotId.value,
    audienceKey: audienceKey.value,
    locale: locale.value,
    shareId: shareId.value,
    pageDraft: pageDraft.value,
    exp: payload.exp,
  };
}

/**
 * The reviewer's credential. Its envelope carries the org because a share row is looked up by
 * `(org, type, key)` — a global id lookup would be the one read in this domain that does not name its
 * tenant.
 */
export function signReviewShare(payload: {
  orgId: string;
  shareId: string;
  expiresAt: number;
}): string {
  return seal({ org: payload.orgId, s: payload.shareId, e: payload.expiresAt });
}

/**
 * Decode a share envelope **without** enforcing expiry.
 *
 * The distinction is what the reviewer sees: a revoked link is 404 (it never existed, as far as the
 * reviewer is concerned) while an expired one is 410 (it existed and is gone). Collapsing both into a
 * signature check would answer 404 for a legitimate link that is simply old.
 */
export function openReviewShare(
  token: string,
  now = Date.now(),
): (ReviewShareToken & { expired: boolean }) | null {
  const payload = open(token);
  if (!payload) return null;
  if (typeof payload.org !== "string" || typeof payload.s !== "string") return null;
  if (typeof payload.e !== "number") return null;
  return { orgId: payload.org, shareId: payload.s, expiresAt: payload.e, expired: payload.e < now };
}

export function verifyReviewShare(token: string, now = Date.now()): ReviewShareToken | null {
  const decoded = openReviewShare(token, now);
  if (!decoded || decoded.expired) return null;
  return { orgId: decoded.orgId, shareId: decoded.shareId, expiresAt: decoded.expiresAt };
}
