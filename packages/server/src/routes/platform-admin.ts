import type { Hono } from "hono";
import {
  createAdminManifestRoutes,
  createPlatformAdminRoutes,
  createPlatformAdminService,
  type PlatformAdminService,
  type PlatformAdminServiceDeps,
  type PlatformAdminStore,
} from "../domains/platform-admin";

/**
 * Mounts the platform-controlled admin registry: the platform-only management API under
 * `/api/platform/admin` and the signed-in caller manifest under `/api/admin/manifest`.
 *
 * The storage argument is the shared PostgreSQL document storage (`DocumentStorageWithListQueries`
 * structurally satisfies `PlatformAdminStore`), so these definitions live in the same `documents`
 * table, version history and op log as every other managed document family.
 */
export function mountPlatformAdminRoutes(
  app: Hono,
  options: {
    storage: PlatformAdminStore;
    platformOrgId?: () => string | null | undefined;
  } & Omit<PlatformAdminServiceDeps, "store">,
): PlatformAdminService {
  const service = createPlatformAdminService({
    store: options.storage,
    ...(options.cursorCodec ? { cursorCodec: options.cursorCodec } : {}),
    ...(options.isKnownPanelKey ? { isKnownPanelKey: options.isKnownPanelKey } : {}),
    ...(options.isKnownPermission ? { isKnownPermission: options.isKnownPermission } : {}),
    ...(options.extensionInstalls ? { extensionInstalls: options.extensionInstalls } : {}),
  });
  app.route("/api/platform/admin", createPlatformAdminRoutes(service));
  app.route(
    "/api/admin",
    createAdminManifestRoutes(service, {
      ...(options.platformOrgId ? { platformOrgId: options.platformOrgId } : {}),
    }),
  );
  return service;
}
