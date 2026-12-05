import { Hono } from "hono";
import type { AuthorizationPort } from "../../../kernel/auth/ports";
import type { DocumentService, DocumentStorage } from "../../../kernel/documents/ports";
import type { AssetBinaryStorage } from "../assets/binary";
import { registerAssetRoutes } from "./routes/assets";
import { registerContentRoutes } from "./routes/content";
import { registerContentTypeRoutes } from "./routes/content-types";
import type { DocumentsRouteDeps } from "./routes/deps";
import { registerDocumentOpsRoutes } from "./routes/document-ops";
import { registerLayoutRoutes } from "./routes/layout";
import { registerPageRoutes } from "./routes/pages";
import { registerRefRoutes } from "./routes/refs";
import { registerSnapshotRoutes } from "./routes/snapshots";
import { registerTenantSettingsRoutes } from "./routes/tenant-settings";

export function createDocumentsRoutes(
  service: DocumentService,
  storage: DocumentStorage,
  binary: AssetBinaryStorage,
  authorization: AuthorizationPort,
  siteDomain?: DocumentsRouteDeps["siteDomain"],
) {
  const routes = new Hono();
  const assetBinary = binary;
  const deps: DocumentsRouteDeps = { service, storage, authorization, siteDomain };

  registerContentTypeRoutes(routes, deps);
  registerTenantSettingsRoutes(routes, deps);
  registerAssetRoutes(routes, deps, assetBinary);
  registerLayoutRoutes(routes, deps);
  registerPageRoutes(routes, deps);
  registerRefRoutes(routes, deps);
  registerSnapshotRoutes(routes, deps);
  registerDocumentOpsRoutes(routes, deps);
  registerContentRoutes(routes, deps);

  return routes;
}
