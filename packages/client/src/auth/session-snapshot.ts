import { type AuthSessionStatus, fetchAuthSessionStatus } from "./team-users";

/**
 * **One** `/session` read per document (H2).
 *
 * Two consumers already ask the same question — the page loader (authority fingerprint / MFA gate) and every admin
 * panel's write affordance (`useAdminSession`) — and each used to call the endpoint itself. Two reads of one authority
 * can disagree for a tick (the shell projected for one answer, the panel gating on another), they double the request,
 * and a slow first answer can land after a newer one and overwrite it. The fix is not "share a React context": it is
 * one in-memory snapshot with a single in-flight promise, so the request exists once and both callers observe the same
 * object.
 *
 * Deliberately **not** `sessionStorage`: a stored identity is a second source of truth that survives a sign-out or a
 * different tab's sign-in. The token already lives in storage (`auth/session.ts`); the answer to "who is this" does
 * not.
 *
 * Rules:
 *  - a fresh snapshot (younger than {@link SESSION_SNAPSHOT_TTL_MS}) is served without a request;
 *  - concurrent callers join the same in-flight promise, so a burst is one fetch;
 *  - a **failed** read is never cached — "we couldn't check" must be re-askable and must not decay into "denied";
 *  - {@link invalidateSessionSnapshot} makes the next caller read again and, crucially, makes any response that was
 *    already in flight unusable: a response started in an older generation cannot overwrite a newer snapshot
 *    (a self-profile save in one panel, an avatar change in another, a login/logout).
 */
export const SESSION_SNAPSHOT_TTL_MS = 2_000;

interface SessionSnapshot {
  session: AuthSessionStatus;
  readAt: number;
  /** The invalidation generation the read started in; a later invalidation makes it uncacheable. */
  generation: number;
}

let snapshot: SessionSnapshot | null = null;
let inFlight: { promise: Promise<AuthSessionStatus>; generation: number } | null = null;
let generation = 0;

export interface SessionSnapshotOptions {
  /**
   * Bypass the TTL: a revalidation (tab focus) or an explicit retry. A concurrent read is still joined — forcing means
   * "do not answer from the cache", not "send a second request while one is already open".
   */
  fresh?: boolean;
}

function startRead(readGeneration: number): Promise<AuthSessionStatus> {
  const promise = fetchAuthSessionStatus().then((session) => {
    // A response from before an invalidation describes an identity we already know changed. It still answers its own
    // caller (that read was real), but it must not become the snapshot: the next consumer would see the stale answer.
    if (readGeneration === generation) {
      snapshot = { session, readAt: Date.now(), generation: readGeneration };
    }
    return session;
  });

  inFlight = { promise, generation: readGeneration };
  const clear = () => {
    if (inFlight?.promise === promise) inFlight = null;
  };
  // Settle the bookkeeping on both outcomes without creating an unhandled rejection.
  void promise.then(clear, clear);
  return promise;
}

/** The shared session answer, read at most once per TTL (and once per burst of concurrent callers). */
export function readSessionSnapshot(
  options: SessionSnapshotOptions = {},
): Promise<AuthSessionStatus> {
  const cached = snapshot;
  if (!options.fresh && cached && Date.now() - cached.readAt < SESSION_SNAPSHOT_TTL_MS) {
    return Promise.resolve(cached.session);
  }
  if (inFlight) return inFlight.promise;
  return startRead(generation);
}

/**
 * Forget the snapshot and any read that is open, in one step.
 *
 * Call it whenever the identity itself changed: sign-in, sign-out, or the caller's own profile/avatar write (the
 * server answers `/session` with the new name/version, and the next read is how the page learns it). A newer call
 * starts a new request immediately; an older in-flight response can no longer be cached.
 */
export function invalidateSessionSnapshot(): void {
  snapshot = null;
  inFlight = null;
  generation += 1;
}
