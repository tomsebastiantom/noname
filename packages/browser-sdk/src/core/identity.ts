import type { ObservabilityUser } from "../types";

/**
 * The SDK's identity: one session id and one optional account.
 *
 * These were mutable fields on the `SessionData` object plus two module-local variables, read both directly
 * (`session.id`) and through closures, and `identify()` overwrote the session object in place. One owner with
 * accessors makes every reader agree and lets a test exercise identity without a browser.
 */
export type SdkIdentity = {
  getSessionId(): string;
  /** Replace the session id (the SDK's `identify`); returns the previous id for logging/tests. */
  identify(sessionId: string): string;
  getUser(): ObservabilityUser | null;
  /** Attach an account; returns true only the first time an account is attached. */
  setUser(user: ObservabilityUser): boolean;
  clearUser(): void;
};

export function createIdentity(initialSessionId: string): SdkIdentity {
  let sessionId = initialSessionId;
  let user: ObservabilityUser | null = null;
  let identified = false;

  return {
    getSessionId() {
      return sessionId;
    },
    identify(next) {
      const previous = sessionId;
      sessionId = next;
      return previous;
    },
    getUser() {
      return user;
    },
    setUser(next) {
      const first = !identified;
      identified = true;
      user = next;
      return first;
    },
    clearUser() {
      user = null;
      identified = false;
    },
  };
}
