/**
 * Typed signup failures — the one vocabulary shared by the wire layer, the catalog actions and the form.
 *
 * Errors are a typed code, not a message: the form decides which label to show from
 * `SIGNUP_SLUG_TAKEN`/`SIGNUP_INVALID_LOCALE`/…, and prose is something a UI must not branch on. The
 * `errorLabelFor` mapping lives in `SignupForm`; the codes live here so the wire layer and the action
 * handlers can agree on them without either importing the component.
 */
export class SignupApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "SignupApiError";
  }

  /**
   * The status token a failure can still carry.
   *
   * `SIGNUP_PROVISIONING_UNAVAILABLE` (503) happens *after* the mailbox was proven and the row was stamped with a
   * token; without it the caller's only way back would be a second claim from scratch. The server includes it in
   * the error details for exactly that reason.
   */
  get statusToken(): string | null {
    const token = this.details?.statusToken;
    return typeof token === "string" && token.length > 0 ? token : null;
  }

  /** Seconds to wait, from the server's `details.retryAfterSeconds` (also sent as `Retry-After`). */
  get retryAfterSeconds(): number | null {
    const value = this.details?.retryAfterSeconds;
    return typeof value === "number" && value > 0 ? value : null;
  }
}

/** Codes the signup service can answer; anything else is treated as `unknown`. */
export const SIGNUP_ERROR_CODES = [
  "SIGNUP_INVALID_EMAIL",
  "SIGNUP_INVALID_SLUG",
  "SIGNUP_INVALID_LOCALE",
  "SIGNUP_SLUG_RESERVED",
  "SIGNUP_SLUG_TAKEN",
  "SIGNUP_RATE_LIMITED",
  "SIGNUP_INVALID_TOKEN",
  "SIGNUP_UNVERIFIED",
  "SIGNUP_SUPERSEDED",
  "SIGNUP_NOT_RETRYABLE",
  "SIGNUP_PROVISIONING_UNAVAILABLE",
] as const;

export type SignupErrorCode = (typeof SIGNUP_ERROR_CODES)[number];

export function isSignupErrorCode(code: string): code is SignupErrorCode {
  return (SIGNUP_ERROR_CODES as readonly string[]).includes(code);
}
