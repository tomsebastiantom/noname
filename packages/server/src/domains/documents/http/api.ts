import { Hono } from "hono";
import type { AuthorizationPort } from "../../../kernel/auth/ports";
import type { DocumentService, DocumentStorage } from "../../../kernel/documents/ports";
import type { CursorCodec } from "../../../kernel/http/pagination";
import type { AssetBinaryStorage } from "../assets/binary";
import type { DocumentsRouteDeps } from "../deps";
import { registerAssetRoutes } from "./routes/assets";
import { registerContentRoutes } from "./routes/content";
import { registerContentTypeRoutes } from "./routes/content-types";
import { registerDocumentOpsRoutes } from "./routes/document-ops";
import { registerLayoutRoutes } from "./routes/layout";
import { registerRedirectRoutes } from "./routes/redirects";
import { registerRefRoutes } from "./routes/refs";
import { registerRouteRoutes } from "./routes/routes";
import { registerTenantLocaleRoutes } from "./routes/site-locales";
import { registerSnapshotRoutes } from "./routes/snapshots";
import { registerTenantSettingsRoutes } from "./routes/tenant-settings";

export function createDocumentsRoutes(
  service: DocumentService,
  storage: DocumentStorage,
  binary: AssetBinaryStorage,
  authorization: AuthorizationPort,
  siteDomain?: DocumentsRouteDeps["siteDomain"],
  preview?: DocumentsRouteDeps["preview"],
  cursorCodec?: CursorCodec,
) {
  const routes = new Hono();
  const assetBinary = binary;
  const deps: DocumentsRouteDeps = {
    service,
    storage,
    authorization,
    siteDomain,
    preview,
    ...(cursorCodec ? { cursorCodec } : {}),
  };

  registerContentTypeRoutes(routes, deps);
  registerTenantSettingsRoutes(routes, deps);
  registerTenantLocaleRoutes(routes, deps);
  registerAssetRoutes(routes, deps, assetBinary);
  registerLayoutRoutes(routes, deps);
  registerRouteRoutes(routes, deps);
  registerRefRoutes(routes, deps);
  registerSnapshotRoutes(routes, deps);
  registerDocumentOpsRoutes(routes, deps);
  // Before the generic content routes: `/redirect/main` must answer as the map, not as a content entry whose type is
  // `redirect` and whose id is `main`. Registration order is the routing rule in Hono.
  registerRedirectRoutes(routes, deps);
  // Last on purpose. `/:type/:id` is the generic content-entry shape and `page` is a registered content type, so a
  // concrete route that also claims a two-segment `/<type>/<id>` path is unreachable (or shadows the content one, as
  // `PUT /page/:pageKey` did — DEF-WALKH-1). Concrete resources must own a distinct path; this last registration is
  // the guard that keeps the remaining ones honest.
  registerContentRoutes(routes, deps);

  return routes;
}
