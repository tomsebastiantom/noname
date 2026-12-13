import { TRANSPORT_FALLBACK } from "@noname/catalog/error-labels";
import { ApiFailureError, isAuthError } from "../lib/api";
import type { LoginFormErrorMessages } from "./login-form-labels";

/**
 * A failed sign-in attempt, in the store's own words.
 *
 * The failure's `code` picks the sentence; the server's message is developer detail and is deliberately not shown for
 * a refused credential, because the provider's phrasing must not tell a stranger whether the account exists. The copy
 * comes from the login layout's `messages` document; `TRANSPORT_FALLBACK` is only for a stored document that predates
 * the `errors` key, so an existing store never renders an empty alert.
 */
export function loginErrorMessage(
  err: unknown,
  messages: { errors?: Partial<LoginFormErrorMessages> },
): string {
  const copy = messages.errors ?? {};
  // This form only runs on a sign-in attempt, so a 401 here is "refused", never "your session expired".
  if (isAuthError(err)) return copy.refused ?? TRANSPORT_FALLBACK.unauthorized;
  // Rate limit, provider outage, validation: the reason is the server's data, and the only detail there is.
  if (err instanceof ApiFailureError) {
    return err.message || (copy.generic ?? TRANSPORT_FALLBACK.generic);
  }
  return copy.generic ?? TRANSPORT_FALLBACK.generic;
}
