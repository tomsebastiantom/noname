import type { Hono } from "hono";
import {
  createDocumentsDomain,
  createRedirectEdgeRoutes,
  type DocumentsDomainDeps,
} from "../domains/documents";

/**
 * Composes and mounts the documents domain. Extracted from `bootstrap.ts` (SRV-C-01).
 *
 * `onContentPublished` is the auth-provider notification the documents domain fires when content is published; it arrives as a parameter because the auth domain
 * is composed separately and the documents domain must not reach into it.
 *
 * Two mounts, one domain: the admin/content API under `/api/documents`, and the **public** redirect map read the edge
 * calls under `/api/edge/redirects` (F4 D7). The second one lives here rather than in `bootstrap.ts` because it is
 * the documents domain's own projection, like `/api/storefront/content` — and because `bootstrap.ts` is a hot file
 * every lane would otherwise queue for.
 *
 * The admin Content entries list has its own contract mount at `/api/admin/content/entries` (same domain/store).
 */
export function mountDocumentRoutes(
  app: Hono,
  options: DocumentsDomainDeps & {
    onContentPublished: (orgId: string, type: string, id: string) => Promise<void>;
  },
): ReturnType<typeof createDocumentsDomain> {
  const docs = createDocumentsDomain(options);
  app.route("/api/admin/content", docs.adminRoutes);
  app.route("/api/documents", docs.routes);
  app.route(
    "/api/edge/redirects",
    createRedirectEdgeRoutes({
      content: docs.service.content,
      tenantSettings: docs.service.tenantSettings,
    }),
  );
  return docs;
}
