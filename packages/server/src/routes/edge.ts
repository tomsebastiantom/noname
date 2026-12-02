import type { Hono } from "hono";
import { createEdgeDomain } from "../domains/edge";

type EdgeDeps = Parameters<typeof createEdgeDomain>[0];

/**
 * Composes and mounts the edge domain, which projects other domains read-only: layout, content, tenant settings and pages from documents, plus audiences,
 * flags and analytics. Extracted from `bootstrap.ts` (SRV-C-01) — it is a composition of seven dependencies and owns no storage, which is what makes it the
 * cleanest seam in the file.
 */
export function mountEdgeRoutes(app: Hono, deps: EdgeDeps): void {
  const edge = createEdgeDomain(deps);
  app.route("/api/edge", edge.routes);
}
