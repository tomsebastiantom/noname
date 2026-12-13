import { warmManagementToken } from "../kernel/auth/zitadel/management";
import { warmEdgeAssertionKeys } from "../platform/edge-assertion";
import { noteSwallowed } from "../platform/swallowed";

/**
 * Retry schedule for the edge JWKS warm.
 *
 * The stack deliberately boots the API *before* the edge (measured 44 s staggered vs 64 s parallel), so the first
 * attempt is guaranteed to be refused. A single attempt therefore produced a stack trace on every dev boot; a
 * schedule long enough to outlive the edge's own boot (~20 s after the API is ready) turns that into one line. The
 * on-demand path in `loadKeySet` (rate-limited to one fetch per 5 s) remains the real guarantee — this only removes
 * the noise and the fail-closed window that nobody had to pay.
 */
const DEFAULT_EDGE_RETRY_DELAYS_MS = [5_000, 15_000, 30_000] as const;

/** A timer must never hold the process open: the API is already serving when this runs. */
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref();
  });

async function warmEdgeKeys(delays: readonly number[]): Promise<void> {
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    if (attempt > 0) await sleep(delays[attempt - 1] ?? 0);
    // Attempts are silent on purpose: the first is refused by construction (the API boots before the edge), and
    // `edge-assertion` reports the outage itself when reachability *changes*. A retry that works is not news; one
    // that never works is, and that is the single line below.
    if (await warmEdgeAssertionKeys()) return;
  }
  // One line, no stack: the cause of every attempt was already recorded by the reachability summary, and the
  // request path keeps retrying. "Fails closed" is stated because it is the one consequence that matters.
  console.warn(
    `[edge-assertion] JWKS still unreachable after ${delays.length + 1} attempts — edge-asserted requests fail closed until the edge answers; verification retries on demand`,
  );
}

/**
 * The caches warm at boot, extracted from `bootstrap.ts` (SRV-C-01, BUG-ADMIN-1).
 *
 * Both warms are the same shape and the same rule: **fire-and-forget, never fatal**. Neither cache is required
 * for the process to start serving — the edge assertion set fails closed until it loads, the management token
 * falls back to the lazy exchange — so an unreachable dependency must cost a log line, not a boot.
 *
 * Why each one is worth a boot-time request:
 * - **Edge JWKS (`warmEdgeAssertionKeys`).** Without it the first authenticated request pays a fetch, and a bad
 *   JWKS URL shows up as a 401 on every request instead of one line in the boot log. Retried on a bounded
 *   schedule because at boot the edge is *always* down, not occasionally.
 * - **ZITADEL management token (BUG-ADMIN-1).** It was cached per process but never warmed, so the first admin
 *   mutation of a process paid the RFC 7523 exchange *inside* the request the edge gives 10 s
 *   (`DEFAULT_FETCH_TIMEOUT_MS`). A cold deactivate then exceeded the budget; the edge answered 503
 *   `origin_timeout` and the origin committed the write anyway, so a successful mutation was reported as a
 *   failure. Warming moves that exchange off the request path.
 */
export function warmBootCaches(options: { edgeRetryDelaysMs?: readonly number[] } = {}): void {
  void warmEdgeKeys(options.edgeRetryDelaysMs ?? DEFAULT_EDGE_RETRY_DELAYS_MS);

  // The outcome is data, not an exception: `warmManagementToken` never throws, and a failed warm leaves the
  // lazy path intact. `noteSwallowed` counts the site and logs the cause, so a boot that could not warm is
  // visible without being fatal.
  void warmManagementToken().then((warm) => {
    if (!warm.ok) {
      noteSwallowed("bootstrap.management-token-warm", warm.error);
      return;
    }
    console.info(`[zitadel] management token warmed at boot in ${Math.round(warm.latencyMs)} ms`);
  });
}
