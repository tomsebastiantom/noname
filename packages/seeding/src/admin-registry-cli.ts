import "dotenv/config";
import { registerVerticalPermissions } from "../../server/src/composition/vertical-permissions";
import { createPostgresNavigationMenuReader } from "../../server/src/domains/documents/adapters/navigation-menus";
import { createPostgresDocumentStorage } from "../../server/src/domains/documents/adapters/postgres";
import { createContentTypesService } from "../../server/src/domains/documents/services/content-types.service";
import { createContentService } from "../../server/src/domains/documents/services/content.service";
import { isRegisteredAdminPanelCapability } from "../../server/src/domains/platform-admin/index";
import { createPlatformAdminService } from "../../server/src/domains/platform-admin/service";
import { createDatabase } from "../../server/src/drizzle";
import { seedAdminNavigationMenus } from "./profiles/platform/navigation-menu-seed";
import { seedAdminRegistry } from "./profiles/platform/admin-registry-seed";
import { PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY } from "./profiles/platform/admin-registry-seed-data";

/**
 * Dedicated bootstrap command for the platform-owned admin panel/route registry.
 *
 *   pnpm seed:admin-registry
 *
 * Requires DATABASE_URL and PLATFORM_ORG_ID. It talks to the shared documents storage directly
 * (no API process needed), through the same registry service the HTTP manager uses: validation,
 * transaction/CAS, drafts, immutable publication snapshots and the `document_ops` audit all run
 * exactly as they do for an operator. Registry panel/route creation is deterministic; re-running is
 * non-destructive and only adds missing seed records, preserving operator edits. The platform-org
 * navigation entries are product-owned Phase-1 seed data and are canonically replaced and
 * republished (matched by `menu`, verified from the published shared slice); operator navigation
 * editing starts with the guarded Phase-2 editor.
 */
const databaseUrl = process.env.DATABASE_URL?.trim();
const platformOrgId = process.env.PLATFORM_ORG_ID?.trim();
if (!databaseUrl) {
  console.error("DATABASE_URL is required to seed the platform admin registry.");
  process.exit(2);
}
if (!platformOrgId) {
  console.error(
    "PLATFORM_ORG_ID is required: admin definitions live in the platform organization.",
  );
  process.exit(2);
}

const db = createDatabase(databaseUrl);
// Route requiredPermissions name kernel + vertical permission keys. The seed process has not run
// the server composition boot, so register the shared vertical manifest vocabulary before the
// registry validates those declarations.
registerVerticalPermissions();
const storage = createPostgresDocumentStorage(db);
const service = createPlatformAdminService({
  store: storage,
  navigation: createPostgresNavigationMenuReader(db),
  // The manager capability panel record is reserved here so the seed can create its record
  // before the parallel UI lane registers the implementation in ADMIN_PANEL_CAPABILITIES.
  // Once registered this predicate is identical to the registry's own check.
  isKnownPanelKey: (key) =>
    isRegisteredAdminPanelCapability(key) || key === PLATFORM_ADMIN_ROUTES_MANAGER_PANEL_KEY,
});

try {
  const summary = await seedAdminRegistry(service, platformOrgId, {
    log: (line) => console.log(line),
  });
  console.log(
    `Admin registry seed complete for platform org ${platformOrgId}: panels created=${summary.panels.created} updated=${summary.panels.updated} published=${summary.panels.published} unchanged=${summary.panels.unchanged} pendingDrafts=${summary.panels.pendingDrafts.join(",") || "none"}; routes created=${summary.routes.created} published=${summary.routes.published} unchanged=${summary.routes.unchanged}.`,
  );
  // The platform org's admin navigation is ordinary content: the content type and both published
  // entries (`admin.sidebar`, `admin.profile`) go through the normal content-type/content services.
  const navigation = await seedAdminNavigationMenus(
    {
      contentTypes: createContentTypesService(storage),
      content: createContentService(storage),
      navigation: createPostgresNavigationMenuReader(db),
    },
    platformOrgId,
    { log: (line) => console.log(line) },
  );
  console.log(
    `Admin navigation seed complete for platform org ${platformOrgId}: content type ${navigation.contentType}; ${navigation.menus
      .map((menu) => `${menu.menu}=${menu.outcome}`)
      .join(", ")}.`,
  );
  await (db as unknown as { $client?: { end?: () => Promise<void> } }).$client
    ?.end?.()
    .catch(() => undefined);
  process.exit(0);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  await (db as unknown as { $client?: { end?: () => Promise<void> } }).$client
    ?.end?.()
    .catch(() => undefined);
  process.exit(1);
}
