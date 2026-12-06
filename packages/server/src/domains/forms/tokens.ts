import { createHmac, timingSafeEqual } from "node:crypto";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";

/**
 * Signed, self-contained links for the capture features (RFC-FORM-003 §3.5, §5.2).
 *
 * Three kinds share one signer because they share one property: **the token is the authorization**, there is no
 * login and no server-side session. A confirmation link, an opt-out link and a resume link are all "prove you
 * received the mail we sent" — one HMAC rule, one expiry rule, one verifier, so a mistake in one is a mistake in
 * all of them and gets caught once.
 *
 * Single use is **not** a property of the token: it is enforced by the row it points at (`confirmed_at` is null
 * until the first confirmation, and the repository's update is conditional). A stateless token cannot be spent,
 * which is the same reason the upload ticket is a table row.
 *
 * The payload is signed with HMAC-SHA256 over base64url JSON, the same shape as the notifications unsubscribe
 * token — an operator reading two links from us should not have to learn two schemes.
 */

export type CaptureTokenKind = "confirm" | "optout" | "resume";

export interface CaptureTokenClaims {
  kind: CaptureTokenKind;
  orgId: string;
  formId: string;
  submissionId: string;
  /** Resume needs the browser session it is resuming (RFC-FORM-003 §5.2 rule 6). */
  clientKey?: string;
  /** Unix seconds. */
  exp: number;
}

export const CONFIRM_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
export const RESUME_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;
/** An opt-out link in an old mail must still work: a year, like the notifications unsubscribe token. */
export const OPTOUT_TOKEN_TTL_SECONDS = 365 * 24 * 60 * 60;

function secret(): string {
  const configured =
    process.env.FORM_CAPTURE_SECRET?.trim() ||
    process.env.COMMS_UNSUBSCRIBE_SECRET?.trim() ||
    process.env.WORKER_SERVER_SECRET?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") {
    throw new ServiceUnavailableError(
      "FORM_CAPTURE_SECRET (or COMMS_UNSUBSCRIBE_SECRET / WORKER_SERVER_SECRET) is required in production",
    );
  }
  // Local development only: stable across restarts so a link minted before a reload still works.
  return "dev-form-capture-secret";
}

function signature(payloadPart: string): string {
  return createHmac("sha256", secret()).update(payloadPart).digest("base64url");
}

/**
 * The form access token (RFC-FORM-003 §5.3).
 *
 * The password gate's proof of a correct password: short-lived, signed with the same secret as the capture links, and
 * scoped to **one org, one form and one stored digest** — a token for the spring intake must not open the autumn one,
 * a token minted on tenant A must not open tenant B even if the form ids happened to collide, and a token minted
 * before the operator rotated the password must stop opening the form (the `fp` claim, see `formAccessFingerprint`).
 *
 * Same scheme as the links above on purpose: one HMAC rule, one expiry rule, one verifier. What differs is the shape
 * (no submission, no single use), the extra scope claim, and the TTL, which is minutes rather than days because this
 * token opens a page while a confirmation link has to survive an inbox.
 */
export interface FormAccessClaims {
  kind: "form-access";
  orgId: string;
  formId: string;
  /** Fingerprint of the stored digest this token was minted for: rotation invalidates it. */
  fp: string;
  /** Unix seconds. Absolute: a re-declared session never extends it. */
  exp: number;
}

export const FORM_ACCESS_TTL_SECONDS = 30 * 60;

/**
 * Mint an access token.
 *
 * `expiresAt` may be supplied to **re-issue without extending**: the resume path passes the deadline the existing
 * token already had, so a leaked cookie cannot be refreshed forever (an absolute window, not a sliding one).
 */
export function signFormAccessToken(
  input: { orgId: string; formId: string; fingerprint: string },
  options: { ttlSeconds?: number; now?: Date; expiresAt?: Date } = {},
): { token: string; expiresAt: Date } {
  const now = options.now ?? new Date();
  const exp = options.expiresAt
    ? Math.floor(options.expiresAt.getTime() / 1000)
    : Math.floor(now.getTime() / 1000) + (options.ttlSeconds ?? FORM_ACCESS_TTL_SECONDS);
  const payload: FormAccessClaims = {
    kind: "form-access",
    orgId: input.orgId,
    formId: input.formId,
    fp: input.fingerprint,
    exp,
  };
  const payloadPart = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return {
    token: `${payloadPart}.${signature(payloadPart)}`,
    expiresAt: new Date(exp * 1000),
  };
}

/**
 * The claims of a token that opens **this** form, or null.
 *
 * A tampered, malformed, expired, wrong-scope or wrong-fingerprint token is null, exactly like `verifyCaptureToken` —
 * the input is a cookie a stranger can edit, so it never throws. The returned `exp` is what the resume path re-issues
 * with, so the window stays absolute.
 */
export function readFormAccessClaims(
  token: string,
  scope: { orgId: string; formId: string; fingerprint: string; now?: Date },
): { exp: number } | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadPart, provided] = parts as [string, string];
  const expected = signature(payloadPart);
  const providedBuf = Buffer.from(provided);
  const expectedBuf = Buffer.from(expected);
  if (providedBuf.length !== expectedBuf.length) return null;
  if (!timingSafeEqual(providedBuf, expectedBuf)) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
  } catch (cause) {
    noteSwallowed("forms.tokens.access-payload", cause);
    return null;
  }
  if (typeof payload !== "object" || payload === null) return null;
  const record = payload as Record<string, unknown>;
  if (
    record.kind !== "form-access" ||
    typeof record.orgId !== "string" ||
    typeof record.formId !== "string" ||
    typeof record.fp !== "string" ||
    typeof record.exp !== "number"
  ) {
    return null;
  }
  if (record.orgId !== scope.orgId || record.formId !== scope.formId) return null;
  if (record.fp !== scope.fingerprint) return null;
  if (record.exp * 1000 <= (scope.now?.getTime() ?? Date.now())) return null;
  return { exp: record.exp };
}

/** Does this token open this form? The boolean face of {@link readFormAccessClaims}. */
export function verifyFormAccessToken(
  token: string,
  scope: { orgId: string; formId: string; fingerprint: string; now?: Date },
): boolean {
  return readFormAccessClaims(token, scope) !== null;
}

export function signCaptureToken(
  input: {
    kind: CaptureTokenKind;
    orgId: string;
    formId: string;
    submissionId: string;
    clientKey?: string;
  },
  options: { ttlSeconds?: number; now?: Date } = {},
): string {
  const ttl =
    options.ttlSeconds ??
    (input.kind === "confirm"
      ? CONFIRM_TOKEN_TTL_SECONDS
      : input.kind === "resume"
        ? RESUME_TOKEN_TTL_SECONDS
        : OPTOUT_TOKEN_TTL_SECONDS);
  const payload: CaptureTokenClaims = {
    kind: input.kind,
    orgId: input.orgId,
    formId: input.formId,
    submissionId: input.submissionId,
    ...(input.clientKey === undefined ? {} : { clientKey: input.clientKey }),
    exp: Math.floor((options.now?.getTime() ?? Date.now()) / 1000) + ttl,
  };
  const payloadPart = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${payloadPart}.${signature(payloadPart)}`;
}

/**
 * Returns null for a tampered, malformed, wrong-kind or expired token — never throws on user input, because the
 * input is a URL a stranger can edit.
 */
export function verifyCaptureToken(
  token: string,
  kind: CaptureTokenKind,
  now: Date = new Date(),
): CaptureTokenClaims | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadPart, provided] = parts as [string, string];
  const expected = signature(payloadPart);
  const providedBuf = Buffer.from(provided);
  const expectedBuf = Buffer.from(expected);
  if (providedBuf.length !== expectedBuf.length) return null;
  if (!timingSafeEqual(providedBuf, expectedBuf)) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
  } catch (cause) {
    // A token a stranger edited is not a failure to report loudly, but it is not nothing either: the count is how a
    // brute-force attempt becomes visible.
    noteSwallowed("forms.tokens.payload", cause);
    return null;
  }
  if (typeof payload !== "object" || payload === null) return null;
  const record = payload as Record<string, unknown>;
  if (
    record.kind !== kind ||
    typeof record.orgId !== "string" ||
    typeof record.formId !== "string" ||
    typeof record.submissionId !== "string" ||
    typeof record.exp !== "number"
  ) {
    return null;
  }
  if (record.exp * 1000 <= now.getTime()) return null;
  return {
    kind,
    orgId: record.orgId,
    formId: record.formId,
    submissionId: record.submissionId,
    ...(typeof record.clientKey === "string" ? { clientKey: record.clientKey } : {}),
    exp: record.exp,
  };
}
