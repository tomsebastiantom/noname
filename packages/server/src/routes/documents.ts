import type { Hono } from "hono";
import { createDocumentsDomain, type DocumentsDomainDeps } from "../domains/documents";

/**
 * Composes and mounts the documents domain. Extracted from `bootstrap.ts` (SRV-C-01).
 *
 * `onContentPublished` is the auth-provider notification the documents domain fires when content is published; it arrives as a parameter because the auth domain
 * is composed separately and the documents domain must not reach into it.
 *
 * The admin/content API is mounted under `/api/documents`. The public projections (`/api/storefront/content` and the
 * edge's `/api/edge/redirects` read) are mounted together by `routes/public-storefront.ts`, which also composes the
 * public readiness authority both need — so every public path is gated by the same instance.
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
  return docs;
}
