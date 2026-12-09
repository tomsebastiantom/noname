import { Hono } from "hono";
import type { AuthorizationPort } from "../../../kernel/auth/ports";
import type { DocumentService, DocumentStorage } from "../../../kernel/documents/ports";
import type { AssetBinaryStorage } from "../assets/binary";
import type { DocumentsRouteDeps } from "../deps";
import { registerAssetRoutes } from "./routes/assets";
import { registerContentRoutes } from "./routes/content";
import { registerContentTypeRoutes } from "./routes/content-types";
import { registerDocumentOpsRoutes } from "./routes/document-ops";
import { registerLayoutRoutes } from "./routes/layout";
import { registerPageRoutes } from "./routes/pages";
import { registerRedirectRoutes } from "./routes/redirects";
import { registerRefRoutes } from "./routes/refs";
import { registerSnapshotRoutes } from "./routes/snapshots";
import { registerTenantSettingsRoutes } from "./routes/tenant-settings";

export function createDocumentsRoutes(
  service: DocumentService,
  storage: DocumentStorage,
  binary: AssetBinaryStorage,
  authorization: AuthorizationPort,
  siteDomain?: DocumentsRouteDeps["siteDomain"],
  preview?: DocumentsRouteDeps["preview"],
) {
  const routes = new Hono();
  const assetBinary = binary;
  const deps: DocumentsRouteDeps = { service, storage, authorization, siteDomain, preview };

  registerContentTypeRoutes(routes, deps);
  registerTenantSettingsRoutes(routes, deps);
  registerAssetRoutes(routes, deps, assetBinary);
  registerLayoutRoutes(routes, deps);
  registerPageRoutes(routes, deps);
  registerRefRoutes(routes, deps);
  registerSnapshotRoutes(routes, deps);
  registerDocumentOpsRoutes(routes, deps);
  // Before the generic content routes: `/redirect/main` must answer as the map, not as a content entry whose type is
  // `redirect` and whose id is `main`. Registration order is the routing rule in Hono.
  registerRedirectRoutes(routes, deps);
  registerContentRoutes(routes, deps);

  return routes;
}
