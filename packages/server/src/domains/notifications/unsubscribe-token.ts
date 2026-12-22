/**
 * Per-recipient unsubscribe token (RFC 8058).
 *
 * The token *is* the identity: a marketing email must carry a link that unsubscribes exactly the
 * person who received it, without a login and without a second click. A shared URL cannot do that —
 * Gmail's guidance is explicit that one link for everyone "drops everyone on your list".
 *
 * Signed with HMAC-SHA256, self-contained (no server-side session), and valid for a year: an
 * unsubscribe link in an old email must still work.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { ServiceUnavailableError } from "../../kernel/errors/domain-error";
import { noteSwallowed } from "../../platform/swallowed";

export interface UnsubscribeTokenClaims {
  orgId: string;
  contactId: string;
  /** Unix seconds. */
  exp: number;
}

const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;

function secret(): string {
  const configured =
    process.env.COMMS_UNSUBSCRIBE_SECRET?.trim() || process.env.WORKER_SERVER_SECRET?.trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") {
    throw new ServiceUnavailableError(
      "COMMS_UNSUBSCRIBE_SECRET (or WORKER_SERVER_SECRET) is required in production",
    );
  }
  // Local development only: a stable value so links survive a restart.
  return "dev-comms-unsubscribe-secret";
}

function signature(payloadPart: string): string {
  return createHmac("sha256", secret()).update(payloadPart).digest("base64url");
}

export function signUnsubscribeToken(input: {
  orgId: string;
  contactId: string;
  ttlSeconds?: number;
  now?: Date;
}): string {
  const payload: UnsubscribeTokenClaims = {
    orgId: input.orgId,
    contactId: input.contactId,
    exp:
      Math.floor((input.now?.getTime() ?? Date.now()) / 1000) +
      (input.ttlSeconds ?? ONE_YEAR_SECONDS),
  };
  const payloadPart = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${payloadPart}.${signature(payloadPart)}`;
}

/** Returns null for a tampered, malformed or expired token — never throws on user input. */
export function verifyUnsubscribeToken(
  token: string,
  now: Date = new Date(),
): UnsubscribeTokenClaims | null {
  const [payloadPart, signaturePart] = token.split(".");
  if (!payloadPart || !signaturePart) return null;

  const expected = signature(payloadPart);
  const provided = Buffer.from(signaturePart);
  const wanted = Buffer.from(expected);
  if (provided.length !== wanted.length || !timingSafeEqual(provided, wanted)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8")) as {
      orgId?: unknown;
      contactId?: unknown;
      exp?: unknown;
    };
    if (typeof parsed.orgId !== "string" || typeof parsed.contactId !== "string") return null;
    if (typeof parsed.exp !== "number") return null;
    if (parsed.exp * 1000 <= now.getTime()) return null;
    return { orgId: parsed.orgId, contactId: parsed.contactId, exp: parsed.exp };
  } catch (cause) {
    noteSwallowed("notifications.unsubscribe-token", cause);
    return null;
  }
}
