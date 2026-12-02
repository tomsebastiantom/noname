import { DomainError, UnauthorizedError } from "../../../../kernel/errors/domain-error";

/**
 * Map a ZITADEL failure to an error the API may show a caller.
 *
 * The provider's `message` was thrown straight through, so internal phrasing (and the difference
 * between "user not found" and "wrong password") reached the client and the browser. Credential
 * failures are one message on purpose; provider detail is logged, never rendered.
 */
export function zitadelLoginError(
  status: number,
  providerMessage?: string,
  fallback = "Invalid email or password",
): DomainError {
  if (status === 401 || status === 403 || status === 400) {
    return new UnauthorizedError(fallback);
  }
  if (status === 429) {
    return new DomainError("Too many sign-in attempts; try again later", "AUTH_RATE_LIMITED", 429);
  }
  if (status >= 500) {
    return new DomainError("Sign-in is temporarily unavailable", "AUTH_PROVIDER_UNAVAILABLE", 503);
  }
  return new DomainError("Sign-in failed", "AUTH_FAILED", 400, {
    providerStatus: status,
    providerMessage: providerMessage ? providerMessage.slice(0, 200) : undefined,
  });
}
