/**
 * The signup session's client-side memory — no network.
 *
 * `sessionStorage`, like the login flow's MFA hand-off: the status token is a bearer for one signup in
 * one tab, and it must survive a reload of the provisioning screen (people reload) without being
 * readable by another tab that somebody left signed in. The verification token is never stored — it
 * arrives in the URL, is spent by the verify action, and is stripped from the address bar immediately.
 *
 * Kept separate from `signup-api.ts`: that module is the handler-only wire layer, and the component
 * only needs these local helpers (never the HTTP calls).
 */
const STATUS_TOKEN_KEY = "noname_signup_status_token";
const EMAIL_KEY = "noname_signup_email";

export function rememberSignup(input: { email: string; statusToken: string }): void {
  try {
    sessionStorage.setItem(STATUS_TOKEN_KEY, input.statusToken);
    sessionStorage.setItem(EMAIL_KEY, input.email);
  } catch {
    // Private mode / storage disabled: the flow still works in this page, it just cannot resume after a reload.
  }
}

export function forgotSignup(): void {
  try {
    sessionStorage.removeItem(STATUS_TOKEN_KEY);
    sessionStorage.removeItem(EMAIL_KEY);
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

/** The `?token=` the verification email carries. Read once, then removed from the URL (it is a credential). */
export function takeVerificationTokenFromUrl(): string | null {
  const url = new URL(window.location.href);
  const token = url.searchParams.get("token");
  if (!token) return null;
  url.searchParams.delete("token");
  window.history.replaceState({}, "", url.pathname + url.search + url.hash);
  return token;
}
