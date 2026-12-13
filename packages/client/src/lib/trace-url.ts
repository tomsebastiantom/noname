/**
 * Trace links, built from deployment configuration instead of a developer's laptop.
 *
 * The admin and the agent diagnostics both offered "open in Jaeger" pointing at `http://localhost:16686` — a URL that
 * means nothing to anyone outside this machine, in a bundle that ships to every store's admin. The base URL is now a
 * build-time value (`JAEGER_UI_URL`, injected by rspack as `__JAEGER_UI_URL__`); when it is not configured there is no
 * link at all, because a dead link is worse than no link.
 *
 * Precedent: the same shape as `oidc.json` — a deployment artifact the build reads, never a runtime guess.
 */
declare const __JAEGER_UI_URL__: string | undefined;

const CONFIGURED_BASE = typeof __JAEGER_UI_URL__ === "string" ? __JAEGER_UI_URL__ : "";

/**
 * `<base>/trace/<id>`, or `null` when no base is configured.
 *
 * Exported separately from `jaegerTraceUrl` so the formatting is testable without a build-time define.
 */
export function traceUrlFrom(
  base: string | null | undefined,
  traceId: string | null | undefined,
): string | null {
  const trimmedBase = (base ?? "").trim().replace(/\/+$/, "");
  const trimmedId = (traceId ?? "").trim();
  if (!trimmedBase || !trimmedId) return null;
  return `${trimmedBase}/trace/${encodeURIComponent(trimmedId)}`;
}

/** The trace link for this build, or `null` when `JAEGER_UI_URL` was not set. */
export function jaegerTraceUrl(traceId: string | null | undefined): string | null {
  return traceUrlFrom(CONFIGURED_BASE, traceId);
}
