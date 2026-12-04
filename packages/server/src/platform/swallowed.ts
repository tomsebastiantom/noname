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
