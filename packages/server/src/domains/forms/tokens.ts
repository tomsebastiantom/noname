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
