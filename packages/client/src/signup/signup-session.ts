import { appLocationHref, getAppLocation, navigateApp } from "../platform/app-navigation";
import { appQueryValue, withAppQuery } from "../platform/app-url-state";

/**
 * The signup session's client-side memory — no network.
 *
 * `sessionStorage`, like the login flow's MFA hand-off: the status token is a bearer for one signup in
 * one tab, and it must survive a reload of the provisioning screen (people reload) without being
 * readable by another tab that somebody left signed in.
 *
 * The verification token is a one-shot credential that arrives in the URL. It is stripped from the
 * address bar immediately, but it IS kept in sessionStorage while a verify attempt is pending so a
 * remount/StrictMode re-run of the signup component can resume the same attempt instead of dropping
 * the result and falling back to the request form. It is cleared once the outcome has been handled
 * (success/resumable → status token remembered; a dead/spent token or other refusal → forgotten),
 * and it is never written into a URL or shared across tabs.
 *
 * Kept separate from `signup-api.ts`: that module is the handler-only wire layer, and the component
 * only needs these local helpers (never the HTTP calls).
 */
const STATUS_TOKEN_KEY = "noname_signup_status_token";
const EMAIL_KEY = "noname_signup_email";
const VERIFICATION_TOKEN_KEY = "noname_signup_verification_token";

export function rememberSignup(input: { email: string; statusToken: string }): void {
  try {
    sessionStorage.setItem(STATUS_TOKEN_KEY, input.statusToken);
    sessionStorage.setItem(EMAIL_KEY, input.email);
    // The verify outcome is handled: the pending one-shot token has no further use.
    sessionStorage.removeItem(VERIFICATION_TOKEN_KEY);
  } catch {
    // Private mode / storage disabled: the flow still works in this page, it just cannot resume after a reload.
  }
}

export function forgotSignup(): void {
  try {
    sessionStorage.removeItem(STATUS_TOKEN_KEY);
    sessionStorage.removeItem(EMAIL_KEY);
    sessionStorage.removeItem(VERIFICATION_TOKEN_KEY);
  } catch {
    /* nothing to forget */
  }
}

export function rememberedSignup(): { statusToken: string | null; email: string | null } {
  try {
    return {
      statusToken: sessionStorage.getItem(STATUS_TOKEN_KEY),
      email: sessionStorage.getItem(EMAIL_KEY),
    };
  } catch {
    return { statusToken: null, email: null };
  }
}

/**
 * Persist the one-shot verification token while its verify call is in flight so a remount (or
 * StrictMode's double effect) resumes it; cleared by `rememberSignup`/`forgotSignup`/`forgetVerificationToken`
 * once the outcome is handled.
 */
export function rememberVerificationToken(token: string): void {
  try {
    sessionStorage.setItem(VERIFICATION_TOKEN_KEY, token);
  } catch {
    // Storage disabled: the in-page verify still runs; only resume-after-remount is lost.
  }
}

export function pendingVerificationToken(): string | null {
  try {
    const token = sessionStorage.getItem(VERIFICATION_TOKEN_KEY);
    return token && token.length > 0 ? token : null;
  } catch {
    return null;
  }
}

export function forgetVerificationToken(): void {
  try {
    sessionStorage.removeItem(VERIFICATION_TOKEN_KEY);
  } catch {
    /* nothing to forget */
  }
}

/** The `?token=` the verification email carries. Read once, then removed from the URL (it is a credential). */
export function takeVerificationTokenFromUrl(): string | null {
  const location = getAppLocation();
  const token = appQueryValue(location, "token");
  if (!token) return null;
  navigateApp(appLocationHref(withAppQuery(location, { token: null })), { replace: true });
  return token;
}
