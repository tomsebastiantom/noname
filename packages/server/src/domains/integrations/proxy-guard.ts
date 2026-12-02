import { ValidationError } from "../../kernel/errors/domain-error";

/** Headers a caller may never set on a proxied request: they can retarget or corrupt the transport. */
const FORBIDDEN_HEADERS = new Set([
  "authorization",
  "cookie",
  "host",
  "content-length",
  "connection",
  "transfer-encoding",
  "upgrade",
]);

/**
 * The proxy targets whichever provider the connection belongs to, so the endpoint is a **path**, never a URL.
 *
 * The underlying client resolves the provider's base URL from the integration; accepting an absolute endpoint
 * (or `//host/…`, or `..` traversal) let a caller turn a provider call into a request somewhere else. The same
 * reasoning applies to transport headers: `host`/`authorization`/`cookie` are the proxy's business, not the
 * caller's.
 */
export function proxyEndpointPath(endpoint: string): string {
  const trimmed = endpoint.trim();
  if (!trimmed) throw new ValidationError("endpoint", "endpoint is required");
  if (trimmed.length > 2048) throw new ValidationError("endpoint", "endpoint is too long");
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    throw new ValidationError("endpoint", "endpoint must be a relative path, not an absolute URL");
  }
  if (trimmed.startsWith("//")) {
    throw new ValidationError("endpoint", "endpoint must not start with //");
  }
  const path = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  if (path.split("/").includes("..")) {
    throw new ValidationError("endpoint", "endpoint must not contain ..");
  }
  return path;
}

export function proxyHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  if (!headers) return {};
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    const key = name.trim().toLowerCase();
    if (!key || FORBIDDEN_HEADERS.has(key)) continue;
    out[name] = value;
  }
  return out;
}
