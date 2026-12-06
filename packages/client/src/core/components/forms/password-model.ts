import { FORM_PASSWORD_MIN_LENGTH } from "@noname/contracts";

/**
 * The gate's submit rule (RFC-FORM-003 §5.3), as a pure function.
 *
 * The component is presentational and the repo has no DOM test layer (see
 * `docs/2026-12-04/TEST-INFRASTRUCTURE-GAP.md`), so the one behaviour worth proving — an attempt is **cleared** after
 * it is sent, so the secret does not sit in the input while the server refuses it — lives here where a unit test can
 * reach it. A refused attempt must not leave the value on screen (a shoulder-surfer, a screenshot, a shared screen),
 * and the browser's own password manager refills it if the visitor wants to retry.
 */
export interface PasswordAttempt {
  /** Whether the attempt should be sent at all: non-empty and not already in flight. */
  submit: boolean;
  /** What the input holds after the click. Always empty once an attempt is sent. */
  nextValue: string;
}

export function passwordAttempt(value: string, pending: boolean): PasswordAttempt {
  if (pending || value.length === 0) return { submit: false, nextValue: value };
  return { submit: true, nextValue: "" };
}

/** What the panel says before a request: the wire's own bound, so a short password is refused in place. */
export function passwordTooShort(value: string): boolean {
  return value.length > 0 && value.length < FORM_PASSWORD_MIN_LENGTH;
}
