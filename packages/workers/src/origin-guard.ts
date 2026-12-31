/**
 * Origin, CSRF and CORS rules for cookie-authenticated requests.
 *
 * A cookie is ambient authority: the browser attaches it to cross-site forms and simple fetches. The edge is the
 * only layer that knows the public host (the origin sees the internal address), so the exact-Origin check lives
 * here. Bearer-authenticated API clients are not ambient and do not need a CSRF token.
 */

export function isUnsafeMethod(method: string): boolean {
  const upper = method.toUpperCase();
  return upper !== "GET" && upper !== "HEAD" && upper !== "OPTIONS";
}

/** The browser-facing host: `Host` header first, then the URL host. */
export function requestPublicHost(request: Request): string {
  const header = request.headers.get("host")?.split(",")[0]?.trim();
  return (header || new URL(request.url).host).toLowerCase();
}

function firstHeaderValue(value: string | null): string {
  return value?.split(",")[0]?.trim().toLowerCase() ?? "";
}

export function publicOriginOf(request: Request): string {
  const url = new URL(request.url);
  const proto =
    firstHeaderValue(request.headers.get("x-forwarded-proto")) || url.protocol.replace(":", "");
  return `${proto}://${requestPublicHost(request)}`;
}

function normalizeOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if (url.origin === "null") return null;
    return url.origin.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Allowed browser origins: the request's own public origin and, when configured, the exact admin origin. No other
 * tenant/storefront origin is allowed to read credentialed responses or drive cookie-auth mutations.
 */
export function allowedOrigins(request: Request, env: { ADMIN_ORIGIN?: string }): string[] {
  const origins = new Set<string>([publicOriginOf(request)]);
  const admin = env.ADMIN_ORIGIN?.trim();
  if (admin) {
    const normalized = normalizeOrigin(admin);
    if (normalized) origins.add(normalized);
  }
  return [...origins];
}

export function originMatchesAllowed(request: Request, env: { ADMIN_ORIGIN?: string }): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return false;
  const normalized = normalizeOrigin(origin);
  return normalized !== null && allowedOrigins(request, env).includes(normalized);
}

/** Exact Origin header match; missing or malformed Origin is a refusal, never a pass. */
export function originRefusalReason(
  request: Request,
  env: { ADMIN_ORIGIN?: string },
): "ok" | "missing" | "mismatch" {
  const origin = request.headers.get("origin");
  if (!origin?.trim()) return "missing";
  const normalized = normalizeOrigin(origin);
  if (!normalized) return "mismatch";
  return allowedOrigins(request, env).includes(normalized) ? "ok" : "mismatch";
}

/** The CSRF token companion cookie is readable by same-origin script and echoed in this header. */
export function csrfHeaderMatches(request: Request, expected: string): boolean {
  const provided = request.headers.get("x-csrf-token")?.trim();
  if (!provided || !expected) return false;
  // Length-equal constant-time comparison; a CSRF token is high-entropy, but compare without early exit.
  if (provided.length !== expected.length) return false;
  let difference = 0;
  for (let i = 0; i < expected.length; i += 1) {
    difference |= expected.charCodeAt(i) ^ provided.charCodeAt(i);
  }
  return difference === 0;
}

/** CORS response headers only for an allowed (same-origin or configured admin) origin. */
export function corsResponseHeaders(
  request: Request,
  env: { ADMIN_ORIGIN?: string },
): Record<string, string> {
  const origin = request.headers.get("origin");
  if (!origin || !originMatchesAllowed(request, env)) return {};
  const normalized = normalizeOrigin(origin);
  if (!normalized) return {};
  return {
    "Access-Control-Allow-Origin": normalized,
    "Access-Control-Allow-Credentials": "true",
    Vary: "Origin",
  };
}

/** Preflight response for an allowed origin; `null` for a non-preflight or disallowed origin. */
export function preflightResponse(
  request: Request,
  env: { ADMIN_ORIGIN?: string },
): Response | null {
  if (request.method.toUpperCase() !== "OPTIONS") return null;
  if (!originMatchesAllowed(request, env)) {
    return Response.json({ error: "Origin not allowed" }, { status: 403 });
  }
  return new Response(null, {
    status: 204,
    headers: {
      ...corsResponseHeaders(request, env),
      "Access-Control-Allow-Methods": "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers":
        "Content-Type, x-csrf-token, Idempotency-Key, x-publishable-key, traceparent, tracestate",
      "Access-Control-Max-Age": "600",
    },
  });
}
