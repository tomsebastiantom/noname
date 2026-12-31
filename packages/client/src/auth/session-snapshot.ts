import { authFlowLabels } from "@noname/layout-defaults";
import { notifyLogin, recordSessionIdentity } from "./session";
import { type AuthSessionStatus, fetchAuthSessionStatus } from "./team-users";

/**
 * **One** `/session` read for the **admin page authority and write-affordance** consumers (H2).
 *
 * Two consumers ask the same question — the page loader (authority fingerprint / MFA gate) and every admin panel's
 * write affordance (`useAdminSession`) — and each used to call the endpoint itself. Two reads of one authority can
 * disagree for a tick (the shell projected for one answer, the panel gating on another), they double the request, and
 * a slow first answer can land after a newer one and overwrite it. The fix is not "share a React context": it is one
 * in-memory snapshot with a single in-flight promise, so the request exists once and both callers observe the same
 * object.
 *
 * Scope, deliberately: this is the identity answer the admin shell and its affordances are gated on. `AuthBar`
 * (storefront identity) and the account-security mount still call `fetchAuthSessionStatus` directly; they render a
 * different surface and are recorded as remaining direct reads in `docs/progress/H2.md`, not silently claimed here.
 *
 * Deliberately **not** `sessionStorage`: a stored identity is a second source of truth that survives a sign-out or a
 * different tab's sign-in. The token already lives in storage (`auth/session.ts`); the answer to "who is this" does
 * not.
 *
 * Rules:
 *  - a fresh snapshot (younger than {@link SESSION_SNAPSHOT_TTL_MS}) is served without a request;
 *  - concurrent callers join the same in-flight promise, so a burst is one fetch;
 *  - a **failed** read is never cached — "we couldn't check" must be re-askable and must not decay into "denied";
 *  - a **hung** read is bounded here, not only by the consuming hook: one dead socket must not wedge every consumer and
 *    every Retry on the same promise forever ({@link SESSION_SNAPSHOT_TIMEOUT_MS}); the timed-out read is forgotten, so
 *    the next call starts a new request;
 *  - {@link invalidateSessionSnapshot} makes the next caller read again and, crucially, makes any response that was
 *    already in flight unusable: a response started in an older generation cannot overwrite a newer snapshot
 *    (a self-profile save in one panel, an avatar change in another, a login/logout).
 */
export const SESSION_SNAPSHOT_TTL_MS = 2_000;

/**
 * The shared read's own deadline.
 *
 * `fetchAuthSessionStatus` (`apiFetchDataParsed` → `fetch`) has no timeout, so an in-flight promise can stay pending
 * indefinitely. Without a bound here, every consumer joins a dead socket and `Retry` joins the same promise — the hook's
 * 8 s timer would fire but the shared read would still be wedged for the rest of the document's life. Set below the
 * hook's timer so this is the primary bound and the hook timer stays the backstop.
 */
export const SESSION_SNAPSHOT_TIMEOUT_MS = 6_000;

/** Why a shared read failed when the socket never answered. Callers treat it like any other unavailable read. */
class SessionReadTimeoutError extends Error {
  constructor() {
    super(authFlowLabels.sessionCheckTimedOutError);
    this.name = "SessionReadTimeoutError";
  }
}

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
  /** Set by the deadline: a response that arrives afterwards is not an answer we waited for, so it is not cached. */
  let timedOut = false;
  const responsePromise = fetchAuthSessionStatus().then((session) => {
    recordSessionIdentity({
      userId: session.userId,
      email: session.email,
      displayName: session.displayName,
    });
    // A response from before an invalidation describes an identity we already know changed. It still answers its own
    // caller (that read was real), but it must not become the snapshot: the next consumer would see the stale answer.
    // The same applies to a response that lost the race with the deadline.
    if (!timedOut && readGeneration === generation) {
      snapshot = { session, readAt: Date.now(), generation: readGeneration };
    }
    return session;
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = globalThis.setTimeout(() => {
      timedOut = true;
      reject(new SessionReadTimeoutError());
    }, SESSION_SNAPSHOT_TIMEOUT_MS);
  });

  const promise = Promise.race([responsePromise, deadline]);
  inFlight = { promise, generation: readGeneration };
  const settle = () => {
    if (timer !== undefined) globalThis.clearTimeout(timer);
    // On timeout this is what lets a Retry start a new request instead of joining the dead one.
    if (inFlight?.promise === promise) inFlight = null;
  };
  // Settle the bookkeeping on both outcomes without creating an unhandled rejection.
  void promise.then(settle, settle);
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

/**
 * Completed login (password, MFA or OAuth callback): the server has set the encrypted cookie instead of returning
 * a token, so the browser re-reads `/session` to establish identity/authority and notifies in-document shells.
 */
export async function completeBrowserLogin(): Promise<void> {
  invalidateSessionSnapshot();
  notifyLogin();
  await readSessionSnapshot({ fresh: true });
}
