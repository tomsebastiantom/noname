import { DomainError } from "../../../kernel/errors/domain-error";

/**
 * The signup flow's failure modes, as codes a client can branch on.
 *
 * Two rules shaped this list:
 *
 * 1. **Email existence is not a code.** An address that already owns a site gets the same 202 as a new one, and the
 *    caller learns the difference only from the mailbox — the documented flow. (There used to be an
 *    `SIGNUP_ALREADY_REGISTERED` refusal at `verify`; it was unreachable behind the partial unique index on email
 *    and was removed rather than kept as a promise the schema already keeps.)
 * 2. **A code per actionable fact.** A taken slug is public information (it is a hostname), so refusing it with
 *    its own code is what lets the UI suggest another one instead of showing "something went wrong".
 */
export type SignupErrorCode =
  | "SIGNUP_INVALID_EMAIL"
  | "SIGNUP_INVALID_SLUG"
  | "SIGNUP_INVALID_LOCALE"
  | "SIGNUP_SLUG_RESERVED"
  | "SIGNUP_SLUG_TAKEN"
  | "SIGNUP_RATE_LIMITED"
  | "SIGNUP_INVALID_TOKEN"
  | "SIGNUP_UNVERIFIED"
  | "SIGNUP_SUPERSEDED"
  | "SIGNUP_NOT_RETRYABLE"
  | "SIGNUP_PROVISIONING_UNAVAILABLE";

export class SignupError extends DomainError {
  constructor(
    code: SignupErrorCode,
    message: string,
    status: 400 | 404 | 409 | 429 | 503,
    details?: Record<string, unknown>,
  ) {
    super(message, code, status, details);
    this.name = "SignupError";
  }
}

export function invalidEmail(): SignupError {
  return new SignupError("SIGNUP_INVALID_EMAIL", "Enter a valid email address.", 400, {
    field: "email",
  });
}

export function invalidSlug(reason: string): SignupError {
  return new SignupError("SIGNUP_INVALID_SLUG", `Choose a valid site address: ${reason}.`, 400, {
    field: "slug",
    reason,
  });
}

export function slugReserved(slug: string): SignupError {
  return new SignupError(
    "SIGNUP_SLUG_RESERVED",
    `"${slug}" is reserved for the platform. Choose another site address.`,
    400,
    { field: "slug", reason: "reserved" },
  );
}

/**
 * The chosen site default is missing, not a locale tag, or not a supported site locale.
 *
 * Also reached by a legacy signup row that was verified without a stored default: the flow fails
 * closed instead of inventing `en-US`, and the person starts again to choose one.
 */
export function invalidLocale(message = "Choose a supported site language."): SignupError {
  return new SignupError("SIGNUP_INVALID_LOCALE", message, 400, { field: "defaultLocale" });
}

export function slugTaken(slug: string): SignupError {
  return new SignupError(
    "SIGNUP_SLUG_TAKEN",
    `"${slug}" is already taken. Choose another site address.`,
    409,
    { field: "slug", reason: "taken" },
  );
}

/**
 * `retryAfterSeconds` is the value the HTTP boundary also writes as the `Retry-After` header
 * (`http/api.ts`), so a well-behaved client and a well-behaved browser back off the same amount.
 */
export function rateLimited(retryAfterSeconds: number): SignupError {
  return new SignupError("SIGNUP_RATE_LIMITED", "Too many attempts. Try again shortly.", 429, {
    retryAfterSeconds: Math.max(1, Math.ceil(retryAfterSeconds)),
  });
}

/**
 * Unknown, expired and already-used are **one** answer.
 *
 * Distinguishing them would tell a caller whether a token they guessed (or intercepted) ever existed, and the
 * only useful next step is the same in all three cases: request a new verification email.
 */
export function invalidToken(status: 400 | 404 = 400): SignupError {
  return new SignupError(
    "SIGNUP_INVALID_TOKEN",
    status === 404
      ? "This signup could not be found. Start again to create your site."
      : "This verification link is invalid or has expired. Start again to get a new one.",
    status,
  );
}

/** Reachable only by a caller holding a status token for a row that has no tenant yet. */
export function notVerified(): SignupError {
  return new SignupError("SIGNUP_UNVERIFIED", "Verify your email address before continuing.", 409);
}

export function notRetryable(status: string): SignupError {
  return new SignupError("SIGNUP_NOT_RETRYABLE", "This signup does not need a retry.", 409, {
    status,
  });
}

/**
 * The claim lost its reservation to a newer one for the same address.
 *
 * Reachable from `retry` (a failed row resumed after a newer signup took the email) — it is *not* reachable from
 * `verify`'s happy path, because the CAS re-establishes the reservation atomically. The actionable answer is "use
 * the newest email": the newer row has a live link.
 */
export function superseded(): SignupError {
  return new SignupError(
    "SIGNUP_SUPERSEDED",
    "A newer signup for this email address exists. Use the link from the most recent email.",
    409,
  );
}

/**
 * The IdP/queue could not start the tenant; the row stays retryable rather than looking lost.
 *
 * The status token travels in the details on purpose. The mailbox is already proven and the row is already
 * `failed` with a token stamped, so losing the caller here would make "request a new link" the only way back —
 * and that link would be for a *second* claim. With the token, the client can poll and use the retry button.
 */
export function provisioningUnavailable(statusToken: string): SignupError {
  return new SignupError(
    "SIGNUP_PROVISIONING_UNAVAILABLE",
    "We could not create your site right now. Try again in a moment.",
    503,
    { statusToken, retryable: true },
  );
}
