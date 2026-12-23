import type { Hono } from "hono";
import { createPreviewRoutes, type PreviewRouteDeps } from "../domains/preview/http/routes";

/**
 * Mount the preview surface with its composition-only ports. Keeping the mount outside bootstrap keeps
 * the root small while still passing every dependency explicitly.
 */
export function mountPreviewRoutes(
  app: Hono,
  shareStore: PreviewRouteDeps["shareStore"],
  commentStore: PreviewRouteDeps["commentStore"],
  audit: PreviewRouteDeps["audit"],
  authorizePageDraft?: PreviewRouteDeps["authorizePageDraft"],
): void {
  app.route(
    "/api/preview",
    createPreviewRoutes({
      shareStore,
      commentStore,
      audit,
      ...(authorizePageDraft ? { authorizePageDraft } : {}),
    }),
  );
}
