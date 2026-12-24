import type { Hono } from "hono";
import { createServerPublicSiteReadiness } from "../composition/readiness";
import { createStorefrontContentRoutes } from "../domains/documents";
import type { PublicSiteReadiness } from "../domains/tenant-registry/ports";
import type { Database } from "../drizzle";
import type { DocumentService, DocumentStorage } from "../kernel/documents/ports";

/**
 * Mounts the public storefront content API and composes the public readiness authority.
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
    documents: { service: Pick<DocumentService, "contentTypes" | "tenantSettings"> };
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
  return readiness;
}
