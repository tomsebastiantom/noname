import { Hono } from "hono";
import { edgeJwks } from "./assertion";
import { createApiProxyRoutes } from "./routes/proxy";
import { createStaticRoutes } from "./routes/static";
import { createStorefrontRoutes } from "./routes/storefront";
import type { Env } from "./types";

const app = new Hono<{ Bindings: Env }>();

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
 * Public key for the per-request identity assertion (docs/2026-11-21/RFC-EDGE-IDENTITY-ASSERTION.md).
 * Public by definition, so it is served openly; a consumer only ever needs this to verify.
 */
app.get("/.well-known/jwks.json", async (c) => {
  const jwks = await edgeJwks(c.env);
  if (!jwks) return c.json({ error: "identity assertion is not configured" }, 404);
  return c.json(jwks, 200, { "cache-control": "public, max-age=300" });
});

app.route("/api", createApiProxyRoutes());
app.route("/", createStaticRoutes());
app.route("/", createStorefrontRoutes());

/**
 * One structured line per request, with the id, site, org source and lane attached. Without this an incident
 * ("the edge 502'd for 40 s") could not be tied to a tenant, a path or a lane from the edge's own output.
 */

export default app;
