import { Hono } from "hono";
import type { createAnalyticsDomain } from "../domains/analytics";
import type { ObservabilityErrorDomain } from "../domains/observability";

/**
 * The `/api/analytics` surface is one prefix with two owners: analytics (events, replay, spans)
 * and observability error-occurrence ingest (browser error reports). Compose both routers into one
 * sub-app and mount that once, so the composition root has a single mount per path and neither
 * domain has to know about the other.
 */
export function mountAnalyticsRoutes(
  app: Hono,
  deps: {
    analytics: Awaited<ReturnType<typeof createAnalyticsDomain>>;
    observabilityErrors: ObservabilityErrorDomain;
  },
): void {
  const routes = new Hono();
  routes.route("/", deps.analytics.routes);
  routes.route("/", deps.observabilityErrors.ingestRoutes);
  app.route("/api/analytics", routes);
}
