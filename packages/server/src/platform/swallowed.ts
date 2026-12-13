import { swallowedFailures } from "../kernel/runtime/metrics";
import { logRaw } from "./logger";

/**
 * Record a deliberately swallowed failure (SRV-C-05).
 *
 * Fire-and-forget work — sweeps, shutdown hooks, best-effort relay cleanup — must not throw into a caller that cannot handle it. But "cannot
 * handle it" is not the same as "nobody needs to know": before this helper, a dozen call sites discarded rejections outright, which made a failing
 * sweep indistinguishable from a sweep that never ran.
 *
 * The site label is a short fixed string supplied by the caller, never derived from input, so the metric's cardinality stays bounded.
 */
export function noteSwallowed(site: string, cause?: unknown): void {
  swallowedFailures.inc({ site });
  logRaw("info", `[swallowed] ${site}`, cause);
}

/**
 * Failure codes that mean "the dependency is not answering **yet**" rather than "this call is broken".
 *
 * A refused connection during a rolling start is expected: the stack deliberately boots the API before its
 * dependencies (the edge starts ~25 s later), so a full stack trace for `ECONNREFUSED` can only ever be noise.
 * The distinction still matters — a bad JWKS URL, a 500 or a malformed body is *not* in this set and keeps its
 * full cause, because that is the case where the trace is the diagnosis.
 */
const UNREACHABLE_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "ABORT_ERR",
]);

function causeCode(cause: unknown): string | null {
  if (!cause || typeof cause !== "object") return null;
  const code = (cause as { code?: unknown }).code;
  if (typeof code === "string" && code) return code;
  // `fetch` failure shape: TypeError("fetch failed") with the socket error nested in `cause`.
  const nested = (cause as { cause?: unknown }).cause;
  if (nested !== cause) {
    const inner = causeCode(nested);
    if (inner !== null) return inner;
  }
  // An `AbortSignal.timeout()` abort carries no code, only a name: it is still "the dependency did not answer in
  // time", which is the same class as a refused connection — not a defect in the call.
  const name = (cause as { name?: unknown }).name;
  return name === "AbortError" || name === "TimeoutError" ? "ETIMEDOUT" : null;
}

/** The transport code for "the dependency is not answering", or `null` for anything else. */
export function unreachableCode(cause: unknown): string | null {
  const code = causeCode(cause);
  return code !== null && UNREACHABLE_CODES.has(code) ? code : null;
}

/** Count a swallowed failure without logging it — for attempts a caller reports as a state, not per call. */
export function countSwallowed(site: string): void {
  swallowedFailures.inc({ site });
}

/**
 * Log an unreachable dependency as one bounded line, and return whether it was that shape.
 *
 * The caller uses the boolean to decide between this and the full `noteSwallowed`: "not up yet" is a state, not a
 * defect, and it must cost one line whether it happens once or on every retry.
 */
export function noteSwallowedUnreachable(site: string, cause?: unknown): boolean {
  const code = unreachableCode(cause);
  if (code === null) return false;
  swallowedFailures.inc({ site });
  logRaw("info", `[swallowed] ${site} — ${code} (dependency not answering yet; retried on demand)`);
  return true;
}
