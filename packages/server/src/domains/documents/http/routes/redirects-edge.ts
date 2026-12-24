import {
  REDIRECT_DOCUMENT_TYPE,
  REDIRECT_MAP_KEY,
  redirectRulesOf,
  servedRedirectMapSchema,
} from "@noname/documents";
import { Hono } from "hono";
import type {
  ContentDocumentService,
  TenantSettingsService,
} from "../../../../kernel/documents/ports";
import { parseWire } from "../../../../kernel/http/parsed-response";
import { error, ok } from "../../../../kernel/http/respond";
import { logLine } from "../../../../platform/logger";
import { resolveSiteIdToOrgId } from "../../../../platform/site-id";
import type { PublicSiteReadiness } from "../../../tenant-registry/ports";

/**
 * The edge's read of one site's published redirect map (F4 D7 / §12.3).
 *
 * The **documents row is the source of truth**; this is the origin read, not a second store. The worker caches the
 * answer in the platform KV under a per-site key with the short TTL the plan asks for, exactly like `resolveSite`
 * and the bot schema read: one cache module, one boundary reader, no redirect-specific cache.
 *
 * Public by construction, like `/api/edge/schema/:siteId`: a redirect is storefront data and the caller is an
 * anonymous browser via the edge. The tenant comes from the path, and the answer is only ever a *published* map —
 * a draft must not redirect anybody.
 *
 * **Readiness-gated like every other public serving path.** A redirect is published site content (D14): a tenant
 * that is not ready or has no explicit default answers 404, so the edge cannot redirect a visitor on behalf of a
 * site that must not be served yet. The worker treats this 404 as "no rules" and falls through to its own
 * readiness gate.
 *
 * An empty map is a 200 with `rules: []`, not a 404: "no redirects" is a fact the edge can cache, while a 404 would
 * make an unpublished map indistinguishable from a broken read.
 */
export function createRedirectEdgeRoutes(deps: {
  content: Pick<ContentDocumentService, "findByType">;
  tenantSettings: TenantSettingsService;
  /** The public readiness authority: a non-servable tenant's redirects are never handed to the edge. */
  readiness: PublicSiteReadiness;
}) {
  const routes = new Hono();

  routes.get("/:siteId", async (c) => {
    const orgId = await resolveSiteIdToOrgId(deps.tenantSettings, c.req.param("siteId"));
    if (!orgId) return error(c, "Unknown site", 404);
    const ready = await deps.readiness.status(orgId);
    if (!ready.ready) return error(c, "Site is not available", 404);

    const rows = await deps.content.findByType(orgId, REDIRECT_DOCUMENT_TYPE);
    const published = rows.find(
      (row) => row.key === REDIRECT_MAP_KEY && row.status === "published",
    );
    if (!published) {
      return ok(c, parseWire(servedRedirectMapSchema, { rules: [] }, "redirect map"));
    }

    // The stored row is re-validated, not merely shape-checked: the schema proves the fields, the rule set proves the
    // targets. A published map that no longer validates is a producer bug, and the edge must not be handed it as if
    // it were an empty map — the reason a bad map is not served still has to be visible somewhere.
    const rules = redirectRulesOf(published.data);
    if (!rules) {
      logLine("warn", "stored redirect map is invalid", {
        orgId,
        documentId: published.id,
      });
      return error(c, "Stored redirect map is invalid", 502);
    }
    return ok(c, parseWire(servedRedirectMapSchema, { rules }, "redirect map"));
  });

  return routes;
}
