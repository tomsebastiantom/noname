import type { Hono } from "hono";
import { createDocumentsDomain, type DocumentsDomainDeps } from "../domains/documents";

/**
 * Composes and mounts the documents domain. Extracted from `bootstrap.ts` (SRV-C-01).
 *
 * `onContentPublished` is the auth-provider notification the documents domain fires when content is published; it arrives as a parameter because the auth domain
 * is composed separately and the documents domain must not reach into it.
 */
export function mountDocumentRoutes(
  app: Hono,
  options: DocumentsDomainDeps & {
    onContentPublished: (orgId: string, type: string, id: string) => Promise<void>;
  },
): ReturnType<typeof createDocumentsDomain> {
  const docs = createDocumentsDomain(options);
  app.route("/api/documents", docs.routes);
  return docs;
}
