import { warmManagementToken } from "../kernel/auth/zitadel/management";
import { warmEdgeAssertionKeys } from "../platform/edge-assertion";
import { noteSwallowed } from "../platform/swallowed";

/**
 * The caches warm at boot, extracted from `bootstrap.ts` (SRV-C-01, BUG-ADMIN-1).
 *
 * Both warms are the same shape and the same rule: **fire-and-forget, never fatal**. Neither cache is required
 * for the process to start serving — the edge assertion set fails closed until it loads, the management token
 * falls back to the lazy exchange — so an unreachable dependency must cost a log line, not a boot.
 *
 * Why each one is worth a boot-time request:
 * - **Edge JWKS (`warmEdgeAssertionKeys`).** Without it the first authenticated request pays a fetch, and a bad
 *   JWKS URL shows up as a 401 on every request instead of one line in the boot log.
 * - **ZITADEL management token (BUG-ADMIN-1).** It was cached per process but never warmed, so the first admin
 *   mutation of a process paid the RFC 7523 exchange *inside* the request the edge gives 10 s
 *   (`DEFAULT_FETCH_TIMEOUT_MS`). A cold deactivate then exceeded the budget; the edge answered 503
 *   `origin_timeout` and the origin committed the write anyway, so a successful mutation was reported as a
 *   failure. Warming moves that exchange off the request path.
 */
export function warmBootCaches(): void {
  void warmEdgeAssertionKeys().then((ok) => {
    if (!ok) {
      console.warn(
        "[edge-assertion] JWKS unreachable at boot — assertion verification fails closed until it is",
      );
    }
  });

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
