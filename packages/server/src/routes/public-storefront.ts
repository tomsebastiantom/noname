import type { Hono } from "hono";
import { createServerPublicSiteReadiness } from "../composition/readiness";
import { createRedirectEdgeRoutes, createStorefrontContentRoutes } from "../domains/documents";
import type { PublicSiteReadiness } from "../domains/tenant-registry/ports";
import type { Database } from "../drizzle";
import type { DocumentService, DocumentStorage } from "../kernel/documents/ports";

/**
 * Mounts the public storefront projections — the content API and the edge's redirect-map read —
 * and composes the public readiness authority they share with the edge and the worker.
 *
 * One readiness instance serves every public path: this route, the edge schema and the worker's slug
 * resolution/HTML gate. It is composed here (rather than inline in `bootstrap.ts`) so the bootstrap
 * ratchet does not grow, and it returns the authority for the routes wired later (edge, tenant
 * resolve). Extracted from `bootstrap.ts` (SRV-C-01).
 */
export function mountPublicStorefront(
  app: Hono,
  options: {
    db: Database;
    storage: DocumentStorage;
    documents: { service: Pick<DocumentService, "content" | "contentTypes" | "tenantSettings"> };
  },
): PublicSiteReadiness {
  const readiness = createServerPublicSiteReadiness({
    db: options.db,
    tenantSettings: options.documents.service.tenantSettings,
  });
  app.route(
    "/api/storefront/content",
    createStorefrontContentRoutes({
      contentTypes: options.documents.service.contentTypes,
      storage: options.storage,
      tenantSettings: options.documents.service.tenantSettings,
      readiness,
    }),
  );
  app.route(
    "/api/edge/redirects",
    createRedirectEdgeRoutes({
      content: options.documents.service.content,
      tenantSettings: options.documents.service.tenantSettings,
      readiness,
    }),
  );
  return readiness;
}
