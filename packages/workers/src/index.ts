import { Hono } from "hono";
import { edgeJwks } from "./assertion";
import { createApiProxyRoutes } from "./routes/proxy";
import { createStaticRoutes } from "./routes/static";
import { createStorefrontRoutes } from "./routes/storefront";
import type { Env } from "./types";

const app = new Hono<{ Bindings: Env }>();

app.get("/health", (c) => c.json({ status: "ok", version: "0.0.1" }));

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

export default app;
