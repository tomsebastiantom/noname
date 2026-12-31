import { fetchWithTimeout, HTTP_BUDGETS } from "@noname/http";
import { storeSlugFromHost } from "@noname/shared";
import { Hono } from "hono";
import { edgeJwks } from "./assertion";
import { corsResponseHeaders, preflightResponse } from "./origin-guard";
import { createRequestContext, logLine, REQUEST_CONTEXT_KEY } from "./request-context";
import { createCachePurgeRoutes } from "./routes/cache-purge";
import { createApiProxyRoutes } from "./routes/proxy";
import { createStaticRoutes } from "./routes/static";
import { createStorefrontRoutes } from "./routes/storefront";
import { endRequestSpan, startRequestSpan } from "./tracing";
import type { Env } from "./types";
import { registerEdgeVerticalManifests } from "./vertical-manifests";

/**
 * Register the vertical role declarations before any request is served: the edge may only assert a
 * role key a registered manifest declares (D-001c), so the vocabulary has to exist in this process.
 */
registerEdgeVerticalManifests();

type Variables = { requestContext: import("./request-context").RequestContext };

const app = new Hono<{ Bindings: Env; Variables: Variables }>();

/**
 * One line per request, with the id, site, org source and lane attached (WRK-10). The context is stored on the
 * request so route log sites report the same id instead of inventing their own message.
 */
app.use("*", async (c, next) => {
  const siteId = storeSlugFromHost(new URL(c.req.url).host);
  const context = createRequestContext(c.req.method, new URL(c.req.url).pathname, {
    traceparent: c.req.header("traceparent"),
    siteId,
    orgSource: siteId ? "host" : "none",
    lane: c.env.EDGE_ASSERTION_PRIVATE_KEY ? "assertion" : "hmac",
  });
  c.set(REQUEST_CONTEXT_KEY, context);
  // WRK-10: the span opens where the context is stamped, so a log line and its span carry the same request id.
  const span = startRequestSpan(context);

  await next();

  // The id is for the client and the log pipeline; an upgrade response cannot carry it.
  if (c.res.status !== 101) {
    try {
      c.res.headers.set("x-request-id", context.requestId);
    } catch {
      // Immutable (or already-consumed) headers: the log line below still has the id.
    }
  }

  const durationMs = Date.now() - context.startedAt;
  endRequestSpan(span, c.res.status, durationMs);
  logLine(context, {
    level: c.res.status >= 500 ? "error" : "info",
    message: "request",
    durationMs,
  });
});

/**
 * Health answers two operational questions the edge could not: which identity lane is live (assertion, HMAC or
 * anonymous) and which build is running (WRK-10).
 */
app.get("/health", (c) => {
  const lane = c.env.EDGE_ASSERTION_PRIVATE_KEY ? "assertion" : "hmac";
  return c.json({
    status: "ok",
    version: "0.0.1",
    buildId: c.env.EDGE_BUILD_ID ?? "dev",
    identityLane: lane,
  });
});

/**
 * Readiness for the edge's serving path: the API's own live dependencies (database and IdP) must be ready *and*
 * reachable from the edge. `/health` above is process liveness only; a process that is alive while the origin is
 * cold or unreachable must not be reported ready.
 */
app.get("/ready", async (c) => {
  const origin = c.env.API_ORIGIN.replace(/\/$/, "");
  try {
    const response = await fetchWithTimeout(`${origin}/ready`, {}, HTTP_BUDGETS.default);
    await response.body?.cancel().catch(() => {});
    return c.json({ ready: response.ok }, response.ok ? 200 : 503);
  } catch {
    return c.json({ ready: false }, 503);
  }
});

/**
 * Public key for the per-request identity assertion (docs/2026-11-21/RFC-EDGE-IDENTITY-ASSERTION.md).
 * Public by definition, so it is served openly; a consumer only ever needs this to verify.
 */
app.get("/.well-known/jwks.json", async (c) => {
  const jwks = await edgeJwks(c.env);
  if (!jwks) return c.json({ error: "identity assertion is not configured" }, 404);
  return c.json(jwks, 200, { "cache-control": "public, max-age=300" });
});

/**
 * CORS for the API only: credentialed requests are readable solely from the request's own origin (same-origin
 * is already unrestricted) or the exact configured ADMIN_ORIGIN. No wildcard and no tenant-origin echo — the
 * cookie is ambient authority, so a cross-origin fetch from another site must not read or drive it.
 */
app.use("/api/*", async (c, next) => {
  const preflight = preflightResponse(c.req.raw, c.env);
  if (preflight) return preflight;
  await next();
  for (const [key, value] of Object.entries(corsResponseHeaders(c.req.raw, c.env))) {
    try {
      c.res.headers.set(key, value);
    } catch {
      // The response headers were already consumed by an upgrade; CORS does not apply to it.
    }
  }
});

/**
 * Cache invalidation is registered **before** the storefront catch-all: it is an origin-to-edge call, not a
 * tenant page, and the storefront route owns every other path. It lives outside `/api` so the proxy never
 * forwards it.
 */
app.route("/", createCachePurgeRoutes());
app.route("/api", createApiProxyRoutes());
app.route("/", createStaticRoutes());
app.route("/", createStorefrontRoutes());

/**
 * One structured line per request, with the id, site, org source and lane attached. Without this an incident
 * ("the edge 502'd for 40 s") could not be tied to a tenant, a path or a lane from the edge's own output.
 */

export default app;
