import { policyFor } from "./route-manifest";

/**
 * Strip a client-supplied `orgId` before forwarding to the origin.
 *
 * Whether a path strips the body or the query is part of the route manifest now; these helpers only apply it.
 */
export function shouldStripBodyOrg(pathname: string, method: string): boolean {
  return policyFor(method, pathname)?.stripOrg === "body";
}

export function shouldStripQueryOrg(pathname: string, method: string): boolean {
  return policyFor(method, pathname)?.stripOrg === "query";
}

/** Remove orgId from public SDK JSON bodies — the edge already resolved the org into `x-org-id`. */
export function stripOrgFromPublicJsonBody(pathname: string, bodyText: string): string {
  if (!bodyText.trim()) return bodyText;

  let parsed: unknown;
  try {
    parsed = JSON.parse(bodyText);
  } catch {
    return bodyText;
  }

  // Flag evaluation carries the org inside `context`; everything else at the top level.
  if (pathname === "/api/flags/evaluate" && parsed && typeof parsed === "object") {
    const body = parsed as Record<string, unknown>;
    if (body.context && typeof body.context === "object" && body.context !== null) {
      const { orgId: _removed, ...rest } = body.context as Record<string, unknown>;
      body.context = rest;
    }
    return JSON.stringify(body);
  }

  if (Array.isArray(parsed)) {
    return bodyText;
  }

  if (parsed && typeof parsed === "object") {
    const { orgId: _removed, ...rest } = parsed as Record<string, unknown>;
    return JSON.stringify(rest);
  }

  return bodyText;
}

/** Drop the orgId query param — the server trusts only the edge's `x-org-id`. */
export function stripOrgFromSearch(pathname: string, search: string): string {
  if (!search || !shouldStripQueryOrg(pathname, "GET")) {
    return search;
  }
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  params.delete("orgId");
  const next = params.toString();
  return next ? `?${next}` : "";
}
