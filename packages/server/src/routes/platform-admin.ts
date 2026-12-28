import type { Hono } from "hono";
import { createPostgresNavigationMenuReader } from "../domains/documents/adapters/navigation-menus";
import {
  type AdminLanguageService,
  createAdminLanguageService,
  createAdminManifestRoutes,
  createPlatformAdminRoutes,
  createPlatformAdminService,
  createPostgresAdminLanguageStore,
  createUserPreferencesRoutes,
  type PlatformAdminService,
  type PlatformAdminServiceDeps,
  type PlatformAdminNavigationReader,
  type PlatformAdminStore,
} from "../domains/platform-admin";
import type { Database } from "../drizzle";

/**
 * Mounts the platform-controlled admin registry: the platform-only management API under
 * `/api/platform/admin`, the signed-in caller manifest under `/api/admin/manifest`, the caller's
 * own account preferences under `/api/me/preferences` (its display language is the first field)
 * and the platform fallback language under `/api/platform/admin/admin-language-fallback`.
 *
 * The storage argument is the shared PostgreSQL document storage (`DocumentStorageWithListQueries`
 * structurally satisfies `PlatformAdminStore`), so these definitions live in the same `documents`
 * table, version history and op log as every other managed document family. The admin-UI language
 * tables (`admin_language_packs`, `platform_admin_settings`, `user_preferences`) live in the
 * same database and are reached through `database` (or a pre-built service in tests).
 */
export function mountPlatformAdminRoutes(
  app: Hono,
  options: {
    storage: PlatformAdminStore;
    platformOrgId?: () => string | null | undefined;
    /** Database used for the admin-UI language tables. Omit only when `adminLanguage` is supplied. */
    database?: Database;
    /** Pre-built admin-language service (tests/composition); takes precedence over `database`. */
    adminLanguage?: AdminLanguageService;
    /** Pre-built navigation reader (tests/composition); otherwise built from `database`. */
    navigation?: PlatformAdminNavigationReader;
  } & Omit<PlatformAdminServiceDeps, "store" | "adminLanguage" | "navigation">,
): PlatformAdminService {
  const adminLanguage =
    options.adminLanguage ??
    (options.database
      ? createAdminLanguageService({ store: createPostgresAdminLanguageStore(options.database) })
      : undefined);
  const navigation =
    options.navigation ??
    (options.database ? createPostgresNavigationMenuReader(options.database) : undefined);
  if (!navigation) {
    throw new Error(
      "mountPlatformAdminRoutes requires a navigation reader (or a database to build one).",
    );
  }
  const service = createPlatformAdminService({
    store: options.storage,
    ...(adminLanguage
      ? {
          adminLanguage: {
            resolveForManifest: ({ userId }) => adminLanguage.resolveForManifest(userId),
          },
        }
      : {}),
    ...(options.cursorCodec ? { cursorCodec: options.cursorCodec } : {}),
    ...(options.isKnownPanelKey ? { isKnownPanelKey: options.isKnownPanelKey } : {}),
    ...(options.isKnownPermission ? { isKnownPermission: options.isKnownPermission } : {}),
    ...(options.extensionInstalls ? { extensionInstalls: options.extensionInstalls } : {}),
    navigation,
  });
  app.route(
    "/api/platform/admin",
    createPlatformAdminRoutes(service, adminLanguage ? { adminLanguage } : {}),
  );
  app.route(
    "/api/admin",
    createAdminManifestRoutes(service, {
      ...(options.platformOrgId ? { platformOrgId: options.platformOrgId } : {}),
    }),
  );
  app.route("/api/me", createUserPreferencesRoutes(adminLanguage ? { adminLanguage } : {}));
  return service;
}
