import type { Hono } from "hono";
import { listProjectAuthorizations } from "../domains/auth/adapters/zitadel/authorizations";
import { createEdgeDomain } from "../domains/edge";

/**
 * The adapter is chosen here rather than by a domain: the edge domain projects permissions from these rows, and the rule is that a domain may depend on a port, never on
 * another domain's adapter (SRV-C-08). `routes/` is the layer that is allowed to pick.
 */
type EdgeDeps = Omit<Parameters<typeof createEdgeDomain>[0], "authorizations">;

/**
 * Composes and mounts the edge domain, which projects other domains read-only: layout, content, tenant settings and pages from documents, plus audiences,
 * flags and analytics. Extracted from `bootstrap.ts` (SRV-C-01) — it is a composition of seven dependencies and owns no storage, which is what makes it the
 * cleanest seam in the file.
 */
export function mountEdgeRoutes(app: Hono, deps: EdgeDeps): void {
  const edge = createEdgeDomain({ ...deps, authorizations: { listProjectAuthorizations } });
  app.route("/api/edge", edge.routes);
}
